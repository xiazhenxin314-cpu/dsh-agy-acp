/**
 * Pure Gemini REST Wire <-> DSH `ctx.llm` translator for `./provider`.
 *
 * Encodes the verified protocol invariants from `agy-byom`, `antigravity-api-patch`,
 * and live `agy acp 1.5.25` L2 tests:
 * 1. Canonical base64 `thoughtSignature` on outgoing `functionCall` parts.
 * 2. Cross-role `functionResponse` extraction (`agy` emits tool results in `role:"model"`).
 * 3. Deterministic `call_<16-hex>` IDs + FIFO correlation + native DSH `createAssistantMessage`
 *    & `createToolResultMessage` construction with cached reasoning / `replayState` replay.
 * 4. Gemini Schema normalization (lowercase `type`, int64 bounds, `properties:{}`).
 * 5. `thinkingConfig` (`thinkingLevel` / `thinkingBudget` incl. `0` and `-1`) alignment.
 * 6. Non-vision model graceful image omission & standard Google Error envelopes.
 *
 * @module host/provider/gemini-translator
 */
import { createHash } from 'node:crypto'
import type { ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import type {
  ContentBlock,
  GenerateOptions,
  RequestMessage,
  StreamChunk,
  ToolCallBlock,
  ToolSchema,
} from '@deepseek-ai/dsh-llm'
import { createAssistantMessage, createToolResultMessage } from '@deepseek-ai/dsh-llm/message'

/** Standard base64 of `"skip_thought_signature_validator"` required by `agy`'s Go protobuf client. */
export const PLACEHOLDER_THOUGHT_SIGNATURE = Buffer.from('skip_thought_signature_validator').toString('base64')

export interface GeminiPart {
  readonly text?: string
  readonly thought?: boolean
  readonly thoughtSignature?: string
  readonly inlineData?: { readonly mimeType?: string; readonly data?: string }
  readonly fileData?: { readonly mimeType?: string; readonly fileUri?: string }
  readonly functionCall?: { readonly id?: string; readonly name: string; readonly args?: Record<string, unknown> }
  readonly functionResponse?: {
    readonly id?: string
    readonly name: string
    readonly response?: unknown
    readonly parts?: readonly GeminiPart[]
  }
}

export interface GeminiContent {
  readonly role?: string
  readonly parts?: readonly GeminiPart[]
}

export interface GeminiThinkingConfig {
  readonly includeThoughts?: boolean
  readonly thinkingLevel?: string
  readonly thinkingBudget?: number
}

export interface GeminiGenerateRequest {
  readonly contents?: readonly GeminiContent[]
  readonly systemInstruction?: { readonly parts?: readonly GeminiPart[] }
  readonly system_instruction?: { readonly parts?: readonly GeminiPart[] }
  readonly tools?: readonly {
    readonly functionDeclarations?: readonly {
      readonly name: string
      readonly description?: string
      readonly parameters?: Record<string, unknown>
      readonly parametersJsonSchema?: Record<string, unknown>
    }[]
  }[]
  readonly generationConfig?: {
    readonly maxOutputTokens?: number
    readonly temperature?: number
    readonly thinkingConfig?: GeminiThinkingConfig
  }
}

export interface TranslationTarget {
  readonly provider: string
  readonly model: string
  readonly supportsImages: boolean
  readonly supportedEfforts?: readonly string[]
  readonly defaultEffort?: string
  readonly explicitEffort?: string
}

export interface CachedAssistantReplay {
  readonly reasoningBlocks: readonly ContentBlock[]
  readonly replayState?: unknown
}

export type InlineImageResolver = (bytes: Uint8Array, mimeType: string) => Promise<ImageAttachmentRef | null>
export type AssistantReplayLookup = (toolCallId: string) => CachedAssistantReplay | undefined

const INT_SCHEMA_KEYS = new Set(['minItems', 'maxItems', 'minLength', 'maxLength', 'minProperties', 'maxProperties'])
const ALLOWED_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp'])
const EFFORT_LADDER = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const

function stableJson(value: unknown, depth = 0): string {
  if (depth > 24 || value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map((v) => stableJson(v, depth + 1)).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v, depth + 1)}`).join(',')}}`
}

export function deriveDeterministicToolCallId(turnIdx: number, partIdx: number, name: string, args: unknown): string {
  const hash = createHash('sha256')
    .update(`${turnIdx}:${partIdx}:${name}:${stableJson(args ?? {})}`)
    .digest('hex')
    .slice(0, 16)
  return `call_${hash}`
}

export function normalizeGeminiToolSchema(node: unknown): Record<string, unknown> {
  if (!node || typeof node !== 'object' || Array.isArray(node)) {
    return { type: 'object', properties: {} }
  }
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    if (k === '$schema') continue
    if (k === 'type' && typeof v === 'string') {
      out[k] = v.toLowerCase()
    } else if (INT_SCHEMA_KEYS.has(k) && typeof v === 'string' && /^\d+$/.test(v)) {
      out[k] = Number.parseInt(v, 10)
    } else if (k === 'properties' && v && typeof v === 'object' && !Array.isArray(v)) {
      const props: Record<string, unknown> = {}
      for (const [pk, pv] of Object.entries(v as Record<string, unknown>)) {
        props[pk] = normalizeGeminiToolSchema(pv)
      }
      out[k] = props
    } else if ((k === 'items' || k === 'additionalProperties') && v && typeof v === 'object') {
      out[k] = normalizeGeminiToolSchema(v)
    } else if ((k === 'anyOf' || k === 'oneOf' || k === 'allOf') && Array.isArray(v)) {
      out[k] = v.map((item) => normalizeGeminiToolSchema(item))
    } else {
      out[k] = v
    }
  }
  if (out.type === 'object' && !out.properties) out.properties = {}
  if (!out.type && out.properties) out.type = 'object'
  return out
}

export function mapThinkingConfigToEffort(
  thinking: GeminiThinkingConfig | undefined,
  target: Pick<TranslationTarget, 'supportedEfforts' | 'defaultEffort' | 'explicitEffort'>,
): string | undefined {
  const supported = target.supportedEfforts ?? []
  const clamp = (desired: string | undefined): string | undefined => {
    if (!desired) return undefined
    if (supported.length === 0) return desired
    if (supported.includes(desired)) return desired
    const rank = EFFORT_LADDER.indexOf(desired as (typeof EFFORT_LADDER)[number])
    if (rank < 0) return target.defaultEffort ?? supported[0]
    for (let i = rank; i >= 0; i--) {
      if (supported.includes(EFFORT_LADDER[i]!)) return EFFORT_LADDER[i]
    }
    for (let i = rank + 1; i < EFFORT_LADDER.length; i++) {
      if (supported.includes(EFFORT_LADDER[i]!)) return EFFORT_LADDER[i]
    }
    return target.defaultEffort ?? supported[0]
  }

  if (target.explicitEffort) return clamp(target.explicitEffort)
  if (!thinking) return clamp(target.defaultEffort)
  if (typeof thinking.thinkingLevel === 'string' && thinking.thinkingLevel.trim().length > 0) {
    const lvl = thinking.thinkingLevel.trim().toLowerCase()
    if (lvl === 'none' || lvl === 'off') return undefined
    return clamp(lvl)
  }
  if (typeof thinking.thinkingBudget === 'number' && Number.isFinite(thinking.thinkingBudget)) {
    if (thinking.thinkingBudget === 0) return undefined
    if (thinking.thinkingBudget === -1 || thinking.thinkingBudget >= 8192) return clamp('high')
    return clamp('low')
  }
  return clamp(target.defaultEffort)
}

export function isBackgroundTitleRequest(url: string, body: GeminiGenerateRequest): boolean {
  const sysText = ((body.systemInstruction ?? body.system_instruction)?.parts ?? [])
    .map((p) => p.text ?? '')
    .join(' ')
    .toLowerCase()
  return (url.includes('flash-lite') || url.includes('flash_lite'))
    && (sysText.includes('conversation title generator') || sysText.includes('short conversation title'))
}

export function estimateCountTokens(body: GeminiGenerateRequest): number {
  const chars = JSON.stringify({
    s: body.systemInstruction ?? body.system_instruction,
    c: body.contents,
  }).length
  return Math.max(1, Math.ceil(chars / 4))
}

export function toGeminiErrorEnvelope(status: number, message: string): {
  readonly error: { readonly code: number; readonly message: string; readonly status: string }
} {
  const grpcStatus = status === 400 ? 'INVALID_ARGUMENT'
    : (status === 401 || status === 403) ? 'PERMISSION_DENIED'
      : status === 404 ? 'NOT_FOUND'
        : status === 429 ? 'RESOURCE_EXHAUSTED'
          : (status === 502 || status === 503 || status === 504) ? 'UNAVAILABLE'
            : 'INTERNAL'
  return { error: { code: status, message, status: grpcStatus } }
}

function serializeToolResponse(response: unknown): { readonly text: string; readonly isError: boolean } {
  if (typeof response === 'string') return { text: response, isError: false }
  if (response && typeof response === 'object' && !Array.isArray(response)) {
    const keys = Object.keys(response)
    const rec = response as Record<string, unknown>
    const isError = typeof rec.error === 'string' && rec.error.length > 0
    if (keys.length === 1 && (keys[0] === 'output' || keys[0] === 'result') && typeof rec[keys[0]!] === 'string') {
      return { text: rec[keys[0]!] as string, isError: false }
    }
    return { text: JSON.stringify(response), isError }
  }
  return { text: JSON.stringify(response ?? {}), isError: false }
}

export async function geminiRequestToDshOptions(
  body: GeminiGenerateRequest,
  target: TranslationTarget,
  resolveImage?: InlineImageResolver,
  lookupReplay?: AssistantReplayLookup,
): Promise<GenerateOptions> {
  const sysParts = (body.systemInstruction ?? body.system_instruction)?.parts ?? []
  const system = sysParts.map((p) => p.text ?? '').filter(Boolean).join('\n') || undefined

  const tools: ToolSchema[] = []
  for (const group of body.tools ?? []) {
    for (const decl of group.functionDeclarations ?? []) {
      tools.push({
        name: decl.name,
        description: decl.description ?? '',
        parameters: normalizeGeminiToolSchema(decl.parametersJsonSchema ?? decl.parameters),
      })
    }
  }

  const messages: RequestMessage[] = []
  const pendingCalls: Array<{ id: string; name: string }> = []
  const knownCallIds = new Set<string>()

  const resolvePartToBlock = async (part: GeminiPart): Promise<ContentBlock | null> => {
    if (typeof part.text === 'string' && part.text.length > 0) {
      return { type: 'text', text: part.text }
    }
    const mime = part.inlineData?.mimeType?.toLowerCase() ?? ''
    if (part.inlineData?.data && ALLOWED_IMAGE_MIMES.has(mime)) {
      if (!target.supportsImages) {
        return { type: 'text', text: '[Image omitted: this model does not support image input.]' }
      }
      if (resolveImage) {
        const bytes = Buffer.from(part.inlineData.data.replace(/\s+/g, ''), 'base64')
        const ref = await resolveImage(bytes, mime)
        if (ref) return { type: 'image', attachment: ref }
      }
      return { type: 'text', text: `[Attached inline image (${mime})]` }
    }
    if (part.fileData?.fileUri) {
      return { type: 'text', text: `[Referenced file (${part.fileData.mimeType ?? 'unknown'}): ${part.fileData.fileUri}]` }
    }
    return null
  }

  for (let turnIdx = 0; turnIdx < (body.contents?.length ?? 0); turnIdx++) {
    const turn = body.contents![turnIdx]!
    const parts = turn.parts ?? []
    const hasFR = parts.some((p) => Boolean(p.functionResponse))

    if (turn.role === 'model' && !hasFR) {
      const content: ContentBlock[] = []
      let hasReasoning = false
      let matchedReplay: CachedAssistantReplay | undefined

      for (let partIdx = 0; partIdx < parts.length; partIdx++) {
        const p = parts[partIdx]!
        if (typeof p.text === 'string' && p.text.length > 0) {
          if (p.thought) {
            hasReasoning = true
            content.push({ type: 'reasoning', text: p.text })
          } else {
            content.push({ type: 'text', text: p.text })
          }
        } else if (p.functionCall) {
          const id = p.functionCall.id || deriveDeterministicToolCallId(turnIdx, partIdx, p.functionCall.name, p.functionCall.args)
          pendingCalls.push({ id, name: p.functionCall.name })
          knownCallIds.add(id)
          if (!matchedReplay && lookupReplay) matchedReplay = lookupReplay(id)
          content.push({
            type: 'tool-call',
            id: id as ToolCallBlock['id'],
            name: p.functionCall.name,
            arguments: JSON.stringify(p.functionCall.args ?? {}),
          })
        }
      }

      // `agy` strips `thought: true` parts when re-sending model tool-call turns;
      // restore the exact reasoning blocks & replayState cached when we emitted them.
      const finalContent = !hasReasoning && matchedReplay && matchedReplay.reasoningBlocks.length > 0
        ? [...matchedReplay.reasoningBlocks, ...content]
        : content

      if (finalContent.length > 0) {
        messages.push(createAssistantMessage({
          content: finalContent,
          source: {
            provider: target.provider,
            model: target.model,
            ...(matchedReplay?.replayState !== undefined ? { replayState: matchedReplay.replayState } : {}),
          },
        }))
      }
      continue
    }

    const userContent: ContentBlock[] = []
    for (const p of parts) {
      if (p.functionResponse) {
        const fr = p.functionResponse
        let matchedId = fr.id
        if (matchedId) {
          const idx = pendingCalls.findIndex((x) => x.id === matchedId)
          if (idx >= 0) pendingCalls.splice(idx, 1)
        } else {
          const idx = pendingCalls.findIndex((x) => x.name === fr.name)
          if (idx >= 0) matchedId = pendingCalls.splice(idx, 1)[0]!.id
        }
        const { text, isError } = serializeToolResponse(fr.response)
        const nestedBlocks: ContentBlock[] = []
        for (const sub of fr.parts ?? []) {
          const b = await resolvePartToBlock(sub)
          if (b) nestedBlocks.push(b)
        }
        if (matchedId && knownCallIds.has(matchedId)) {
          messages.push(createToolResultMessage({
            callId: matchedId as ToolCallBlock['id'],
            content: [{ type: 'text', text }, ...nestedBlocks],
            isError,
          }))
        } else {
          userContent.push({ type: 'text', text: `[Earlier tool result (${fr.name})]\n${text}` }, ...nestedBlocks)
        }
      } else {
        const b = await resolvePartToBlock(p)
        if (b) userContent.push(b)
      }
    }
    if (userContent.length > 0) {
      messages.push({ role: 'user', content: userContent })
    }
  }

  const reasoningEffort = mapThinkingConfigToEffort(body.generationConfig?.thinkingConfig, target)
  return {
    provider: target.provider,
    model: target.model,
    messages,
    ...(system ? { system } : {}),
    ...(tools.length > 0 ? { tools } : {}),
    ...(reasoningEffort ? { reasoningEffort: reasoningEffort as GenerateOptions['reasoningEffort'] } : {}),
    ...(typeof body.generationConfig?.maxOutputTokens === 'number'
      ? { maxTokens: body.generationConfig.maxOutputTokens }
      : {}),
  }
}

function parseSafeToolArgs(raw: string): Record<string, unknown> {
  if (!raw || !raw.trim()) return {}
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

export interface GeminiStreamState {
  inputTokens: number
  outputTokens: number
  totalTokens: number
  cachedReadTokens: number
  reasoningTokens: number
}

export function createGeminiStreamState(): GeminiStreamState {
  return { inputTokens: 0, outputTokens: 0, totalTokens: 0, cachedReadTokens: 0, reasoningTokens: 0 }
}

/** Translate one DSH `StreamChunk` into zero or more Gemini SSE JSON payloads. */
export function dshChunkToGeminiPayloads(
  chunk: StreamChunk,
  state: GeminiStreamState,
): readonly Record<string, unknown>[] {
  if (chunk.type === 'reasoning-delta' && chunk.text) {
    return [{ candidates: [{ content: { role: 'model', parts: [{ text: chunk.text, thought: true }] }, index: 0 }] }]
  }
  if (chunk.type === 'text-delta' && chunk.text) {
    return [{ candidates: [{ content: { role: 'model', parts: [{ text: chunk.text }] }, index: 0 }] }]
  }
  if (chunk.type === 'block-end' && chunk.block.type === 'tool-call') {
    const tc = chunk.block
    return [{
      candidates: [{
        content: {
          role: 'model',
          parts: [{
            functionCall: { id: String(tc.id), name: tc.name, args: parseSafeToolArgs(tc.arguments) },
            thoughtSignature: PLACEHOLDER_THOUGHT_SIGNATURE,
          }],
        },
        index: 0,
      }],
    }]
  }
  if (chunk.type === 'usage') {
    state.inputTokens = chunk.usage.inputTokens
    state.outputTokens = chunk.usage.outputTokens
    state.totalTokens = chunk.usage.totalTokens ?? (chunk.usage.inputTokens + chunk.usage.outputTokens)
    state.cachedReadTokens = chunk.usage.cacheReadTokens ?? 0
    state.reasoningTokens = chunk.usage.reasoningTokens ?? 0
    return []
  }
  if (chunk.type === 'finish') {
    if (chunk.reason.kind === 'error' || chunk.reason.kind === 'aborted') return []
    const finishReason = chunk.reason.kind === 'max-tokens' ? 'MAX_TOKENS' : 'STOP'
    return [{
      candidates: [{ content: { role: 'model', parts: [] }, finishReason, index: 0 }],
      usageMetadata: {
        promptTokenCount: state.inputTokens,
        candidatesTokenCount: state.outputTokens,
        totalTokenCount: state.totalTokens || (state.inputTokens + state.outputTokens),
        ...(state.cachedReadTokens > 0 ? { cachedContentTokenCount: state.cachedReadTokens } : {}),
        ...(state.reasoningTokens > 0 ? { thoughtsTokenCount: state.reasoningTokens } : {}),
      },
    }]
  }
  return []
}

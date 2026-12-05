/** Attachment conversion, compaction context, ACP session open/reuse, and model/mode sync helpers. */
import type { ContentBlock as AcpContentBlock, McpServer } from '@agentclientprotocol/sdk'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ContentBlock as DshContentBlock, RequestMessage } from '@deepseek-ai/dsh-llm'
import { buildAcpPromptForTurn } from '../adapter/compaction-guard.js'
import type { AcpAgentLink } from '../acp/agent-link.js'
import type { AcpSessionStore } from '../acp/session-store.js'
import { getSessionDesiredAcpMode } from '../commands/acp-command-bridge.js'
import type { AgyAcpPluginConfig } from '../config.js'
import type { AgyRuntimeProjectionState } from '../gate/projection.js'
import type { FamilyDefaultTracker } from '../gate/rpc-gate.js'
import type { McpBridge } from '../mcp/mcp-bridge.js'
import { getOptionalService } from '../service-lookup.js'

interface AttachmentsLike {
  admitPromptContent?(content: readonly unknown[]): Promise<DshContentBlock[]>
  readImage?(ref: unknown, signal?: AbortSignal): Promise<{ ref?: { mediaType?: string }; data: Uint8Array }>
  fileHostPath?(ref: unknown): string | undefined
}

interface FileUploadsLike {
  resolve?(agent: Agent, receiptId: unknown): Record<string, unknown> | undefined
}

export interface PreparedUserPrompt {
  readonly userMessageContent: DshContentBlock[]
  readonly latestAcpBlocks: AcpContentBlock[]
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

async function resolveImageToAcpBlock(
  rec: Record<string, unknown>,
  attachments: AttachmentsLike | undefined,
  signal?: AbortSignal,
): Promise<AcpContentBlock> {
  const inlineData = typeof rec.data === 'string' && rec.data.length > 0 ? rec.data : undefined
  const inlineMime = typeof rec.mediaType === 'string'
    ? rec.mediaType
    : typeof rec.mimeType === 'string' ? rec.mimeType : undefined
  if (inlineData && inlineMime) {
    return { type: 'image', data: inlineData, mimeType: inlineMime }
  }

  const att = asRecord(rec.attachment)
  if (att && typeof attachments?.readImage === 'function') {
    try {
      const stored = await attachments.readImage(att, signal)
      if (stored?.data && stored.data.byteLength > 0) {
        const mimeType =
          (typeof stored.ref?.mediaType === 'string' && stored.ref.mediaType)
          || (typeof att.mediaType === 'string' && att.mediaType)
          || 'image/png'
        return { type: 'image', data: Buffer.from(stored.data).toString('base64'), mimeType }
      }
    } catch {
      // Fall back to text reference if attachment read fails.
    }
  }

  const label = (typeof att?.name === 'string' && att.name)
    || (typeof att?.path === 'string' && att.path)
    || (typeof att?.attachmentId === 'string' && att.attachmentId)
    || 'attached'
  return { type: 'text', text: `[image: ${label}]` }
}

function resolveFileToText(rec: Record<string, unknown>, attachments: AttachmentsLike | undefined): string {
  const att = asRecord(rec.attachment)
  if (att) {
    let hostPath: string | undefined
    if (typeof attachments?.fileHostPath === 'function') {
      try {
        hostPath = attachments.fileHostPath(att)
      } catch {
        hostPath = undefined
      }
    }
    const path = hostPath || (typeof att.path === 'string' ? att.path : undefined)
    const name = typeof att.name === 'string' && att.name ? att.name : 'file'
    return path ? `[Attached file: ${name} (${path})]` : `[Attached file: ${name} (local)]`
  }
  return typeof rec.path === 'string' && rec.path.trim() ? `[file: ${rec.path}]` : '[file attached]'
}

export async function preparePromptContent(
  ctx: Context,
  agent: Agent,
  rawContent: readonly unknown[],
  signal?: AbortSignal,
): Promise<PreparedUserPrompt> {
  const fileUploads = getOptionalService<FileUploadsLike>(ctx, 'fileUploads')
  const attachments = getOptionalService<AttachmentsLike>(ctx, 'attachments')
  const resolvedParts: unknown[] = rawContent.map((part) => {
    const rec = asRecord(part)
    if (rec?.type === 'file' && rec.receiptId !== undefined && typeof fileUploads?.resolve === 'function') {
      return fileUploads.resolve(agent, rec.receiptId) ?? part
    }
    return part
  })

  const latestAcpBlocks: AcpContentBlock[] = []
  const fallbackUserBlocks: DshContentBlock[] = []
  let canAdmitAll = typeof attachments?.admitPromptContent === 'function' && resolvedParts.length > 0

  for (const part of resolvedParts) {
    const rec = asRecord(part)
    if (!rec) {
      canAdmitAll = false
      continue
    }
    if (rec.type === 'text' && typeof rec.text === 'string') {
      if (rec.text.trim()) latestAcpBlocks.push({ type: 'text', text: rec.text })
      fallbackUserBlocks.push({ type: 'text', text: rec.text })
    } else if (rec.type === 'image') {
      latestAcpBlocks.push(await resolveImageToAcpBlock(rec, attachments, signal))
      fallbackUserBlocks.push(
        asRecord(rec.attachment)
          ? { type: 'image', attachment: rec.attachment as never }
          : { type: 'text', text: `[image: ${typeof rec.name === 'string' && rec.name ? rec.name : 'attached'}]` },
      )
    } else if (rec.type === 'file') {
      const fileText = resolveFileToText(rec, attachments)
      latestAcpBlocks.push({ type: 'text', text: fileText })
      if (asRecord(rec.attachment)) {
        fallbackUserBlocks.push({ type: 'file', attachment: rec.attachment as never })
      } else {
        canAdmitAll = false
        fallbackUserBlocks.push({ type: 'text', text: fileText })
      }
    } else {
      canAdmitAll = false
    }
  }

  let userMessageContent = fallbackUserBlocks
  if (canAdmitAll && typeof attachments?.admitPromptContent === 'function') {
    try {
      const admitted = await attachments.admitPromptContent(resolvedParts)
      if (Array.isArray(admitted) && admitted.length > 0) userMessageContent = admitted
    } catch {
      // Keep fallback blocks in minimal test doubles.
    }
  }
  if (userMessageContent.length === 0) userMessageContent = [{ type: 'text', text: 'Continue.' }]
  return { userMessageContent, latestAcpBlocks }
}

export function buildDriverPromptBlocks(
  agent: Agent,
  prepared: PreparedUserPrompt,
  isFreshAcpSession: boolean,
  prevSyncedCount: number,
  forwardWorkspaceInstructions: boolean,
): { blocks: AcpContentBlock[]; nextSyncedCount: number } {
  const sessionLike = agent.session as unknown as { deriveMessages?: () => readonly RequestMessage[] }
  if (typeof sessionLike.deriveMessages === 'function') {
    const derived = sessionLike.deriveMessages()
    const { blocks, nextSyncedCount } = buildAcpPromptForTurn(derived, prevSyncedCount, isFreshAcpSession, {
      forwardWorkspaceInstructions,
    })
    if (prepared.latestAcpBlocks.length > 0) {
      const syncPrefix = isFreshAcpSession && derived.length > 1 && blocks[0]?.type === 'text'
        && blocks[0].text.startsWith('<session_context_sync>')
        ? [blocks[0]]
        : []
      return { blocks: [...syncPrefix, ...prepared.latestAcpBlocks], nextSyncedCount }
    }
    return { blocks, nextSyncedCount }
  }
  return {
    blocks: prepared.latestAcpBlocks.length > 0 ? prepared.latestAcpBlocks : [{ type: 'text', text: 'Continue.' }],
    nextSyncedCount: prevSyncedCount + 1,
  }
}

export function resolveTargetModelAndEffort(
  runtime: AgyRuntimeProjectionState | undefined,
  defaultsTracker?: FamilyDefaultTracker,
): { modelId?: string; reasoningEffort?: string } {
  const runtimeAny = runtime as (AgyRuntimeProjectionState & { readonly reasoningEffort?: string | null }) | undefined
  const agyDefault = defaultsTracker?.getAgyDefault()
  const modelId = runtime?.lockedModel ?? runtime?.pendingModel ?? agyDefault?.model ?? undefined
  const reasoningEffort =
    runtime?.lockedReasoningEffort
    ?? runtime?.pendingReasoningEffort
    ?? runtimeAny?.reasoningEffort
    ?? agyDefault?.reasoningEffort
    ?? undefined
  return { ...(modelId ? { modelId } : {}), ...(reasoningEffort ? { reasoningEffort } : {}) }
}

export async function syncAcpSessionOptions(
  ctx: Context,
  link: AcpAgentLink,
  acpSessionId: string,
  dshSessionId: string,
  agent: Agent,
  config: AgyAcpPluginConfig,
  target: { readonly modelId?: string; readonly reasoningEffort?: string },
  signal?: AbortSignal,
): Promise<void> {
  const catalog = link.catalog
  if (typeof link.setConfigOption === 'function') {
    if (target.modelId && catalog?.modelOptionId) {
      await link.setConfigOption(acpSessionId, catalog.modelOptionId, target.modelId, signal).catch((err) => {
        ctx.logger?.warn?.(`dsh-agy-acp: setConfigOption(model=${target.modelId}) failed:`, err)
      })
    }
    if (target.reasoningEffort && catalog?.thoughtOptionId) {
      await link.setConfigOption(acpSessionId, catalog.thoughtOptionId, target.reasoningEffort, signal).catch((err) => {
        ctx.logger?.warn?.(`dsh-agy-acp: setConfigOption(thought_level=${target.reasoningEffort}) failed:`, err)
      })
    }
  }
  if (typeof link.setSessionMode === 'function') {
    const desiredMode = getSessionDesiredAcpMode(dshSessionId, agent, config)
    const currentMode = typeof link.getSessionMode === 'function' ? link.getSessionMode(acpSessionId) : undefined
    if (currentMode === undefined || desiredMode !== currentMode) {
      await link.setSessionMode(acpSessionId, desiredMode, signal).catch((err) => {
        ctx.logger?.warn?.(`dsh-agy-acp: setSessionMode(${desiredMode}) failed:`, err)
      })
    }
  }
}

export async function openOrReuseAcpSession(opts: {
  link: AcpAgentLink
  sessionId: string
  cwd: string
  currentReplaceGen: number
  saved: ReturnType<AcpSessionStore['get']>
  systemPromptAppend: string | undefined
  prepareMcp: () => Promise<{ mcpServers?: McpServer[]; tenantKey?: string }>
  commitTenant: (tenantKey: string | undefined) => void
  mcpBridge: McpBridge
  signal: AbortSignal
}): Promise<{ acpSessionId: string; isFreshAcpSession: boolean }> {
  const caps = opts.link.capabilities as { loadSession?: unknown; sessionCapabilities?: { load?: unknown } } | undefined
  const supportsLoad = Boolean(caps?.loadSession || caps?.sessionCapabilities?.load)

  if (opts.saved && opts.saved.cwd === opts.cwd && opts.saved.lastSurfaceReplaceGeneration === opts.currentReplaceGen) {
    if (supportsLoad && typeof opts.link.loadSession === 'function') {
      const { mcpServers, tenantKey } = await opts.prepareMcp()
      try {
        await opts.link.loadSession(opts.saved.acpSessionId, opts.cwd, {
          ...(mcpServers ? { mcpServers } : {}),
          ...(opts.systemPromptAppend ? { systemPromptAppend: opts.systemPromptAppend } : {}),
          signal: opts.signal,
        })
        opts.commitTenant(tenantKey)
        return { acpSessionId: opts.saved.acpSessionId, isFreshAcpSession: false }
      } catch {
        opts.mcpBridge.releaseTenant(tenantKey)
      }
    } else {
      return { acpSessionId: opts.saved.acpSessionId, isFreshAcpSession: false }
    }
  }

  const { mcpServers, tenantKey } = await opts.prepareMcp()
  try {
    const created = await opts.link.newSession(opts.cwd, {
      ...(mcpServers ? { mcpServers } : {}),
      ...(opts.systemPromptAppend ? { systemPromptAppend: opts.systemPromptAppend } : {}),
      signal: opts.signal,
    })
    opts.commitTenant(tenantKey)
    return { acpSessionId: created.sessionId, isFreshAcpSession: true }
  } catch (err) {
    opts.mcpBridge.releaseTenant(tenantKey)
    throw err
  }
}

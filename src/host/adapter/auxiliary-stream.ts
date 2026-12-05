/**
 * Fallback model metadata and isolated one-shot auxiliary ACP stream (`session-title`, `compaction`).
 *
 * @module host/adapter/auxiliary-stream
 */
import type { GenerateOptions, LlmModelInfo, ReasoningEffortId, StreamChunk } from '@deepseek-ai/dsh-llm'
import { AGY_PROVIDER_ID, contextWindowForAgyModel } from '../../shared/constants.js'
import type { AgyAdvertisedModel } from '../../shared/contracts.js'
import type { AcpAgentLink } from '../acp/agent-link.js'
import type { AgyProcessPool } from '../acp/process-pool.js'
import { buildAuxiliaryPrompt } from './compaction-guard.js'

export const DEFAULT_FALLBACK_EFFORTS: readonly { readonly id: string; readonly name: string }[] = [
  { id: 'low', name: 'Low' },
  { id: 'medium', name: 'Medium' },
  { id: 'high', name: 'High' },
]

export const FALLBACK_MODELS: readonly AgyAdvertisedModel[] = [
  {
    id: 'gemini-4-hydrogen-high',
    name: 'Gemini 4 Hydrogen (High)',
    contextWindow: contextWindowForAgyModel('gemini-4-hydrogen-high'),
    efforts: DEFAULT_FALLBACK_EFFORTS,
    defaultEffort: 'medium',
  },
  {
    id: 'gemini-4-neon-high',
    name: 'Gemini 4 Neon (High)',
    contextWindow: contextWindowForAgyModel('gemini-4-neon-high'),
    efforts: DEFAULT_FALLBACK_EFFORTS,
    defaultEffort: 'medium',
  },
]

export function toDshModelInfo(m: AgyAdvertisedModel): LlmModelInfo {
  return {
    provider: AGY_PROVIDER_ID,
    id: m.id,
    name: m.name,
    ...(m.description ? { description: m.description } : {}),
    inputModalities: ['text'],
  }
}


export async function* runAuxiliaryAcpStream(
  options: GenerateOptions,
  deps: {
    readonly pool: AgyProcessPool
    readonly applyModelSelection: (
      link: AcpAgentLink,
      acpSessionId: string,
      model: string,
      reasoningEffort: ReasoningEffortId | undefined,
      signal?: AbortSignal,
    ) => Promise<void>
  },
): AsyncIterable<StreamChunk> {
    const link = await deps.pool.ensureLink(options.signal)
    const created = await link.newSession(process.cwd(), options.signal)
    const acpSessionId = created.sessionId
    await deps.applyModelSelection(link, acpSessionId, options.model, options.reasoningEffort, options.signal)

    const blocks = buildAuxiliaryPrompt({ system: options.system, messages: options.messages })
    let textBuffer = ''
    let index = 0
    let started = false

    const chunks: string[] = []
    let wake: (() => void) | undefined
    let finished = false
    let promptError: unknown

    const unregister = link.registerSession(acpSessionId, {
      onUpdate: (upd) => {
        if (upd.sessionUpdate === 'agent_message_chunk' && upd.content.type === 'text') {
          chunks.push(upd.content.text)
          const w = wake
          wake = undefined
          w?.()
        }
      },
      onPermission: async () => ({ outcome: { outcome: 'cancelled' } }),
    })

    void link.prompt(acpSessionId, blocks, options.signal).then(
      () => {
        finished = true
        unregister()
        const w = wake
        wake = undefined
        w?.()
      },
      (err) => {
        promptError = err
        finished = true
        unregister()
        const w = wake
        wake = undefined
        w?.()
      },
    )

    const onAbort = (): void => {
      const w = wake
      wake = undefined
      w?.()
    }
    options.signal?.addEventListener('abort', onAbort, { once: true })

    try {
      while (!finished || chunks.length > 0) {
        if (options.signal?.aborted) {
          await link.cancel(acpSessionId).catch(() => {})
          if (started) {
            yield { type: 'block-end', index: index - 1, block: { type: 'text', text: textBuffer } }
          }
          yield {
            type: 'finish',
            reason: { kind: 'aborted', failure: { code: 'ABORTED', message: 'Auxiliary ACP call aborted' } },
          }
          return
        }
        const next = chunks.shift()
        if (next !== undefined) {
          if (!started) {
            started = true
            yield { type: 'block-start', index: index++, blockType: 'text' }
          }
          textBuffer += next
          yield { type: 'text-delta', index: index - 1, text: next }
          continue
        }
        await new Promise<void>((resolve) => {
          wake = resolve
        })
      }

      if (started) {
        yield { type: 'block-end', index: index - 1, block: { type: 'text', text: textBuffer } }
      }
      if (promptError) {
        yield {
          type: 'finish',
          reason: {
            kind: 'error',
            failure: {
              code: 'ACP_AUX_ERROR',
              message: promptError instanceof Error ? promptError.message : String(promptError),
            },
          },
        }
        return
      }
      yield { type: 'finish', reason: { kind: 'stop' } }
    } finally {
      options.signal?.removeEventListener('abort', onAbort)
      unregister()
    }
  }

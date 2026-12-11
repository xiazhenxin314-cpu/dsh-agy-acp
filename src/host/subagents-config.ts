/**
 * Config owned by the `./subagents` subpath plugin ("Antigravity ACP DSH 多模型子代理").
 * Stores only the optional default DSH subagent model selection (`null` = auto fallback).
 *
 * @module host/subagents-config
 */
import z from '@deepseek-ai/schemastery'
import { AGY_PROVIDER_ID } from '../shared/constants.js'
import type { AgySubagentDefaultModelRef } from '../shared/contracts.js'
import type { VolatileField } from './config.js'

export interface AgySubagentsPluginConfig {
  /** Volatile default `{ provider, model, reasoningEffort? }` for DSH subagents (`null` = auto). */
  defaultModel: VolatileField<AgySubagentDefaultModelRef | null>
}

export const SubagentsConfig = z.object({
  defaultModel: z
    .union([
      z.object({
        provider: z.string(),
        model: z.string(),
        reasoningEffort: z.string(),
      }),
      z.const(null),
    ])
    .default(null)
    .volatile()
    .description('Default DSH ctx.llm model used when AGY spawns a DSH subagent without explicit provider/model.'),
}) as unknown as z<AgySubagentsPluginConfig>

export interface SubagentsConfigEditor {
  edit(entry: unknown, fn: (current: Record<string, unknown>) => Record<string, unknown>): Promise<void>
}

export interface SubagentsWriteResult {
  readonly status: 200 | 400 | 500
  readonly defaultModel?: AgySubagentDefaultModelRef | null
  readonly error?: string
}

export interface SubagentsConfigWriter {
  snapshot(): AgySubagentDefaultModelRef | null
  write(payload: Record<string, unknown>): Promise<SubagentsWriteResult>
}

const MAX_TOKEN_LEN = 160
// eslint-disable-next-line no-control-regex -- intentionally rejects ASCII control chars in provider/model ids
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/

/** Parse `{ provider, model, reasoningEffort? }` or `null`; returns `undefined` on malformed input. */
export function parseDefaultSubagentModelInput(raw: unknown): AgySubagentDefaultModelRef | null | undefined {
  if (raw === null) return null
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const rec = raw as Record<string, unknown>
  if (typeof rec.provider !== 'string' || typeof rec.model !== 'string') return undefined
  if (CONTROL_CHAR_RE.test(rec.provider) || CONTROL_CHAR_RE.test(rec.model)) return undefined
  const provider = rec.provider.trim()
  const model = rec.model.trim()
  if (
    !provider || !model
    || provider.length > MAX_TOKEN_LEN || model.length > MAX_TOKEN_LEN
    || provider.toLowerCase() === AGY_PROVIDER_ID
  ) {
    return undefined
  }
  const effortRaw = rec.reasoningEffort
  if (effortRaw !== undefined && typeof effortRaw !== 'string') return undefined
  if (typeof effortRaw === 'string' && CONTROL_CHAR_RE.test(effortRaw)) return undefined
  const reasoningEffort = typeof effortRaw === 'string' && effortRaw.trim()
    ? effortRaw.trim()
    : undefined
  if (reasoningEffort && reasoningEffort.length > MAX_TOKEN_LEN) {
    return undefined
  }
  return {
    provider,
    model,
    ...(reasoningEffort ? { reasoningEffort } : {}),
  }
}

export function readDefaultSubagentModel(config: AgySubagentsPluginConfig): AgySubagentDefaultModelRef | null {
  const raw = config.defaultModel?.get?.()
  const parsed = parseDefaultSubagentModelInput(raw)
  return parsed === undefined ? null : parsed
}

export function createSubagentsWriter(deps: {
  readonly config: AgySubagentsPluginConfig
  readonly getEntry: () => unknown
  readonly getEditor: () => SubagentsConfigEditor | undefined
}): SubagentsConfigWriter {
  let writeQueue: Promise<void> = Promise.resolve()

  return {
    snapshot(): AgySubagentDefaultModelRef | null {
      return readDefaultSubagentModel(deps.config)
    },

    write(payload: Record<string, unknown>): Promise<SubagentsWriteResult> {
      const task = writeQueue.then(async (): Promise<SubagentsWriteResult> => {
        if (!('defaultModel' in payload)) {
          return { status: 400, error: 'defaultModel is required' }
        }
        const next = parseDefaultSubagentModelInput(payload.defaultModel)
        if (next === undefined) {
          return { status: 400, error: 'Invalid defaultModel selection' }
        }
        const serialized = next === null
          ? null
          : {
              provider: next.provider,
              model: next.model,
              ...(next.reasoningEffort ? { reasoningEffort: next.reasoningEffort } : {}),
            }
        const editor = deps.getEditor()
        const entry = deps.getEntry()
        if (editor && entry !== undefined) {
          try {
            await editor.edit(entry, (current) => ({
              ...current,
              defaultModel: serialized,
            }))
          } catch (err) {
            return {
              status: 500,
              error: err instanceof Error ? err.message : 'Failed to persist subagents config',
            }
          }
        } else {
          deps.config.defaultModel?.set?.(serialized)
        }
        return { status: 200, defaultModel: readDefaultSubagentModel(deps.config) }
      })
      writeQueue = task.then(() => undefined, () => undefined)
      return task
    },
  }
}

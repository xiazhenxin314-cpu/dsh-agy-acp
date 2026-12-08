/**
 * Config owned by the `./provider` subpath plugin ("Antigravity ACP DSH 模型桥接").
 * Stores only the user-selected allowlist of existing DSH `ctx.llm` models;
 * never duplicates provider credentials, base URLs, or model catalogs.
 *
 * @module host/provider-config
 */
import z from '@deepseek-ai/schemastery'
import type { AgyBridgedModelRef } from '../shared/contracts.js'
import type { VolatileField } from './config.js'

export interface AgyProviderPluginConfig {
  /** Volatile allowlist of existing DSH `{ provider, model }` entries bridged into AGY ACP. */
  enabledModels: VolatileField<AgyBridgedModelRef[]>
}

export const ProviderConfig = z.object({
  enabledModels: z
    .array(z.object({
      provider: z.string(),
      model: z.string(),
    }))
    .default([])
    .volatile()
    .description('Allowlisted DSH ctx.llm models exposed inside Antigravity ACP.'),
}) as unknown as z<AgyProviderPluginConfig>

export interface ProviderConfigEditor {
  edit(entry: unknown, fn: (current: Record<string, unknown>) => Record<string, unknown>): Promise<void>
}

export interface ProviderWriteResult {
  readonly status: 200 | 400 | 409 | 500
  readonly enabledModels?: readonly AgyBridgedModelRef[]
  readonly error?: string
}

export interface ProviderConfigWriter {
  snapshot(): readonly AgyBridgedModelRef[]
  write(payload: Record<string, unknown>): Promise<ProviderWriteResult>
}

const MAX_ENABLED_MODELS = 64
const MAX_TOKEN_LEN = 160

/** Deduplicate and validate allowlist entries; returns null on malformed payload. */
export function parseEnabledModelsInput(raw: unknown): readonly AgyBridgedModelRef[] | null {
  if (!Array.isArray(raw)) return null
  if (raw.length > MAX_ENABLED_MODELS) return null
  const seen = new Set<string>()
  const out: AgyBridgedModelRef[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') return null
    const rec = item as Record<string, unknown>
    const provider = typeof rec.provider === 'string' ? rec.provider.trim() : ''
    const model = typeof rec.model === 'string' ? rec.model.trim() : ''
    if (!provider || !model || provider.length > MAX_TOKEN_LEN || model.length > MAX_TOKEN_LEN) {
      return null
    }
    const key = `${provider}\0${model}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ provider, model })
  }
  return out
}

export function readProviderEnabledModels(config: AgyProviderPluginConfig): readonly AgyBridgedModelRef[] {
  const raw = config.enabledModels?.get?.()
  return parseEnabledModelsInput(raw) ?? []
}

export function createProviderWriter(deps: {
  readonly config: AgyProviderPluginConfig
  readonly getEntry: () => unknown
  readonly getEditor: () => ProviderConfigEditor | undefined
}): ProviderConfigWriter {
  let writeQueue: Promise<void> = Promise.resolve()

  return {
    snapshot(): readonly AgyBridgedModelRef[] {
      return readProviderEnabledModels(deps.config)
    },

    write(payload: Record<string, unknown>): Promise<ProviderWriteResult> {
      const task = writeQueue.then(async (): Promise<ProviderWriteResult> => {
        if (!('enabledModels' in payload)) {
          return { status: 400, error: 'enabledModels is required' }
        }
        const next = parseEnabledModelsInput(payload.enabledModels)
        if (!next) {
          return { status: 400, error: 'Invalid enabledModels list' }
        }
        const editor = deps.getEditor()
        const entry = deps.getEntry()
        if (editor && entry !== undefined) {
          try {
            await editor.edit(entry, (current) => ({
              ...current,
              enabledModels: next.map((m) => ({ provider: m.provider, model: m.model })),
            }))
          } catch (err) {
            return {
              status: 500,
              error: err instanceof Error ? err.message : 'Failed to persist provider config',
            }
          }
        } else {
          deps.config.enabledModels?.set?.(next.map((m) => ({ provider: m.provider, model: m.model })))
        }
        return { status: 200, enabledModels: readProviderEnabledModels(deps.config) }
      })
      writeQueue = task.then(() => undefined, () => undefined)
      return task
    },
  }
}

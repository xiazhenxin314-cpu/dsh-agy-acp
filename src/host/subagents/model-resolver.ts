/**
 * Decoupled model pool and 4-tier deterministic route resolver for `./subagents`.
 *
 * Never inherits `parent.model.current()` (which is `agy-acp` on an AGY root
 * session) and never requires `./provider`'s `GeminiLoopbackServer` to be
 * enabled: reads live DSH `ctx.llm` models directly, optionally filtered by
 * `./provider`'s allowlist or DSH's `subagentModelSelection` when configured.
 *
 * @module host/subagents/model-resolver
 */
import type { Context } from '@deepseek-ai/cordis'
import { AGY_PROVIDER_ID } from '../../shared/constants.js'
import type {
  AgyBridgedModelRef,
  AgyDshCatalogModel,
  AgySubagentDefaultModelRef,
} from '../../shared/contracts.js'
import { listDshCatalogModels } from '../provider-catalog.js'
import { getActiveProviderRuntime } from '../provider-state.js'
import { getOptionalService } from '../service-lookup.js'

interface SubagentModelSelectionServiceLike {
  allowedRoutes?(): readonly { readonly provider: string; readonly model: string }[] | undefined
  defaultRoute?(): { readonly provider: string; readonly model: string } | undefined
  defaultModel?(): { readonly provider: string; readonly model: string } | undefined
}

interface LlmPreflightLike {
  resolveCallConfig?(
    input: { readonly provider: string; readonly model: string; readonly reasoningEffort?: string },
    signal?: AbortSignal,
  ): Promise<unknown>
}

export interface SubagentModelPool {
  readonly allDshModels: readonly AgyDshCatalogModel[]
  readonly selectableModels: readonly AgyDshCatalogModel[]
  readonly allowlistSource: 'provider-allowlist' | 'dsh-subagent-policy' | 'all-dsh-llm'
}

export interface RequestedSubagentRoute {
  readonly provider?: string
  readonly model?: string
  readonly reasoningEffort?: string
}

export interface ResolvedSubagentRoute {
  readonly provider: string
  readonly model: string
  readonly reasoningEffort?: string
  readonly source: 'explicit' | 'agy-settings-default' | 'dsh-settings-default' | 'pool-first'
}

function sameRoute(
  a: { readonly provider: string; readonly model: string },
  b: { readonly provider: string; readonly model: string },
): boolean {
  return a.provider === b.provider && a.model === b.model
}

function readDshSubagentPolicy(ctx: Context): {
  readonly allowed?: readonly AgyBridgedModelRef[]
  readonly defaultRoute?: AgyBridgedModelRef
} {
  const svc = getOptionalService<SubagentModelSelectionServiceLike>(ctx, 'subagentModelSelection')
  if (!svc) return {}
  let allowed: readonly AgyBridgedModelRef[] | undefined
  try {
    const raw = svc.allowedRoutes?.()
    if (Array.isArray(raw) && raw.length > 0) {
      allowed = raw.filter(
        (r): r is AgyBridgedModelRef =>
          Boolean(r) && typeof r.provider === 'string' && typeof r.model === 'string' && r.provider !== AGY_PROVIDER_ID,
      )
    }
  } catch { /* ignore */ }
  let defaultRoute: AgyBridgedModelRef | undefined
  try {
    const rawDef = svc.defaultRoute?.() ?? svc.defaultModel?.()
    if (
      rawDef && typeof rawDef.provider === 'string' && typeof rawDef.model === 'string'
      && rawDef.provider !== AGY_PROVIDER_ID
    ) {
      defaultRoute = { provider: rawDef.provider, model: rawDef.model }
    }
  } catch { /* ignore */ }
  return {
    ...(allowed && allowed.length > 0 ? { allowed } : {}),
    ...(defaultRoute ? { defaultRoute } : {}),
  }
}

/**
 * List live DSH `ctx.llm` models available for DSH subagents.
 * Decoupled from `./provider` runtime activation: if `./provider` is active with
 * a non-empty allowlist, intersect with it; else if DSH `subagentModelSelection`
 * restricts routes, intersect with it; else expose all live DSH `ctx.llm` models.
 */
export async function listSelectableSubagentModels(ctx: Context): Promise<SubagentModelPool> {
  const allDshModels = (await listDshCatalogModels(ctx)).filter((m) => m.provider !== AGY_PROVIDER_ID)
  const providerAllowlist = getActiveProviderRuntime()?.listAllowlistedModels?.() ?? []
  if (providerAllowlist.length > 0) {
    const filtered = allDshModels.filter((m) => providerAllowlist.some((allow) => sameRoute(m, allow)))
    return {
      allDshModels,
      selectableModels: filtered,
      allowlistSource: 'provider-allowlist',
    }
  }
  const dshPolicy = readDshSubagentPolicy(ctx)
  if (dshPolicy.allowed && dshPolicy.allowed.length > 0) {
    const filtered = allDshModels.filter((m) => dshPolicy.allowed!.some((allow) => sameRoute(m, allow)))
    return {
      allDshModels,
      selectableModels: filtered,
      allowlistSource: 'dsh-subagent-policy',
    }
  }
  return {
    allDshModels,
    selectableModels: allDshModels,
    allowlistSource: 'all-dsh-llm',
  }
}

/**
 * 4-tier deterministic route resolution (never falls back to `parent.model.current()`):
 * 1. Explicit `(provider, model)` argument from AGY (validated against selectable pool);
 * 2. Configured default model in Settings -> Antigravity (`agyDefaultModel`);
 * 3. Silent fallback: DSH subagent `defaultModel` (if selectable) -> first selectable model;
 * 4. Fail-closed error before `startActivation`.
 */
export async function resolveSubagentRoute(deps: {
  readonly ctx: Context
  readonly requested: RequestedSubagentRoute
  readonly agyDefaultModel: AgySubagentDefaultModelRef | null
  readonly signal?: AbortSignal
}): Promise<ResolvedSubagentRoute> {
  const { ctx, requested, agyDefaultModel, signal } = deps
  const reqProvider = requested.provider?.trim() || undefined
  const reqModel = requested.model?.trim() || undefined
  const reqEffort = requested.reasoningEffort?.trim() || undefined

  if (reqProvider === AGY_PROVIDER_ID) {
    throw new Error(
      `dsh-agy-acp/subagents: provider "${AGY_PROVIDER_ID}" is an Antigravity ACP root engine and cannot be used as a DSH subagent route. Call dsh_subagent_list_models to pick a DSH ctx.llm model.`,
    )
  }
  if ((reqProvider && !reqModel) || (!reqProvider && reqModel)) {
    throw new Error('dsh-agy-acp/subagents: `provider` and `model` must both be provided together, or both omitted.')
  }

  const pool = await listSelectableSubagentModels(ctx)
  const inPool = (p: string, m: string) => pool.selectableModels.some((c) => c.provider === p && c.model === m)

  let chosen: ResolvedSubagentRoute | undefined

  if (reqProvider && reqModel) {
    if (!inPool(reqProvider, reqModel)) {
      const hint = pool.selectableModels.slice(0, 8).map((c) => `${c.provider}/${c.model}`).join(', ') || '(none)'
      throw new Error(
        `dsh-agy-acp/subagents: route "${reqProvider}/${reqModel}" is not available in the current DSH subagent model pool (${pool.allowlistSource}). Available: ${hint}`,
      )
    }
    chosen = {
      provider: reqProvider,
      model: reqModel,
      ...(reqEffort ? { reasoningEffort: reqEffort } : {}),
      source: 'explicit',
    }
  } else if (agyDefaultModel && inPool(agyDefaultModel.provider, agyDefaultModel.model)) {
    const modelEntry = pool.selectableModels.find((c) => sameRoute(c, agyDefaultModel))
    const persistedEffort = agyDefaultModel.reasoningEffort?.trim() || undefined
    // E1 P0 guard: an AGY-explicit effort stays fail-closed (preflight validates it),
    // but a stale persisted default must degrade to the model's default effort instead
    // of bricking every default spawn with `UNSUPPORTED_REASONING_EFFORT`.
    const persistedEffortSupported = persistedEffort !== undefined
      && modelEntry?.efforts.some((e) => e.id === persistedEffort) === true
    const effort = reqEffort ?? (persistedEffortSupported ? persistedEffort : undefined)
    if (!reqEffort && persistedEffort !== undefined && !persistedEffortSupported) {
      ctx.logger?.warn?.(
        `dsh-agy-acp/subagents: ignoring persisted reasoningEffort "${persistedEffort}" for ${agyDefaultModel.provider}/${agyDefaultModel.model}: the live model does not offer it, falling back to its default effort.`,
      )
    }
    chosen = {
      provider: agyDefaultModel.provider,
      model: agyDefaultModel.model,
      ...(effort ? { reasoningEffort: effort } : {}),
      source: 'agy-settings-default',
    }
  } else {
    const dshDefault = readDshSubagentPolicy(ctx).defaultRoute
    if (dshDefault && inPool(dshDefault.provider, dshDefault.model)) {
      chosen = {
        provider: dshDefault.provider,
        model: dshDefault.model,
        ...(reqEffort ? { reasoningEffort: reqEffort } : {}),
        source: 'dsh-settings-default',
      }
    } else if (pool.selectableModels.length > 0) {
      const first = pool.selectableModels[0]!
      chosen = {
        provider: first.provider,
        model: first.model,
        ...(reqEffort ? { reasoningEffort: reqEffort } : {}),
        source: 'pool-first',
      }
    }
  }

  if (!chosen) {
    throw new Error(
      'dsh-agy-acp/subagents: no selectable DSH ctx.llm models are available. Configure a DSH LLM provider (or check Settings -> Antigravity) and call dsh_subagent_list_models.',
    )
  }

  // Preflight via live `ctx.llm.resolveCallConfig` when available so invalid routes fail fast before `startActivation`.
  const llm = getOptionalService<LlmPreflightLike>(ctx, 'llm')
  if (typeof llm?.resolveCallConfig === 'function') {
    await llm.resolveCallConfig(
      {
        provider: chosen.provider,
        model: chosen.model,
        ...(chosen.reasoningEffort ? { reasoningEffort: chosen.reasoningEffort } : {}),
      },
      signal,
    )
  }

  return chosen
}

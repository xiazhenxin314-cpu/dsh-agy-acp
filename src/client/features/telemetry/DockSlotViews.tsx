/**
 * Native DSH dock delegate & session telemetry slot views.
 *
 * @module client/features/telemetry/DockSlotViews
 */
import { useMemo, useSyncExternalStore, type ReactNode } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import { AGY_PROJECTION_KEY, AGY_TELEMETRY_PROJECTION_NAME } from '../../../shared/constants.js'
import { projectedFamily } from '../engine-toggle/session.js'
import { findTurnTelemetry } from './format.js'
import { AgyActivityPill, AgyContextRing, AgyUsagePill, useAgyTelemetry } from './TelemetryDockPills.js'
import { TurnTelemetryBadge } from './TurnTelemetryBadge.js'
import type { LOCALE_NS } from '../../messages.js'

export type DockProps = PropsRuntime<'conversation.composer.dock'> & PropsLocale<typeof LOCALE_NS>
export type TurnTailProps = PropsRuntime<'conversation.chat.turnTail'> & PropsLocale<typeof LOCALE_NS>

interface ObservableLike<T = unknown> {
  getSnapshot(): T
  subscribe(listener: () => void): () => void
}

type ObservableSnapshot<T> = ObservableLike<T>

interface SlotEntryLike {
  readonly component: (props: Record<string, unknown>) => ReactNode
  readonly options: { readonly id?: string; readonly priority?: number }
  readonly locale?: string
  readonly inject?: (standard: Record<string, unknown>) => Record<string, unknown>
}

const hookSelectorCache = new WeakMap<ObservableLike, <R>(selector: (value: unknown) => R) => R>()

/** Stable fallback used while the native dock entry has no settings source. */
const DETAILED_MODE_SOURCE: ObservableSnapshot<'compact' | 'detailed'> = {
  subscribe: () => () => {},
  getSnapshot: () => 'detailed',
}

function makeObservableHook(source: ObservableLike) {
  let hook = hookSelectorCache.get(source)
  if (!hook) {
    hook = function useInjectedObservable<R>(selector: (value: unknown) => R): R {
      const value = useSyncExternalStore(source.subscribe, source.getSnapshot)
      return selector(value)
    }
    hookSelectorCache.set(source, hook)
  }
  return hook
}

function findNativeDockEntry(ctx: Context, id: 'activity' | 'usage'): SlotEntryLike | undefined {
  const slotsApi = ctx.slots as unknown as { entries?: (key: string) => readonly SlotEntryLike[] }
  if (typeof slotsApi.entries !== 'function') return undefined
  return slotsApi
    .entries('conversation.composer.dock')
    .find(entry => entry.options?.id === id && (entry.options.priority ?? 0) > -1)
}

function resolvePerformanceSource(
  nativeEntry: SlotEntryLike | undefined,
  props: Record<string, unknown>,
): ObservableSnapshot<'compact' | 'detailed'> {
  const injected = nativeEntry?.inject?.(props)
  const hooks = injected && typeof injected === 'object' ? (injected as { hooks?: Record<string, unknown> }).hooks : undefined
  const perfSource = hooks?.performanceUsage as ObservableSnapshot<'compact' | 'detailed'> | undefined
  if (!perfSource || typeof perfSource.subscribe !== 'function' || typeof perfSource.getSnapshot !== 'function') {
    return DETAILED_MODE_SOURCE
  }
  return perfSource
}

/**
 * Performance and usage detail preference of the native Chat settings. The
 * hook always runs — falling back to `detailed` — so the delegate keeps the
 * same hook order even when the native entry is missing on one render and
 * present on the next.
 */
function usePerformanceMode(
  nativeEntry: SlotEntryLike | undefined,
  props: Record<string, unknown>,
): 'compact' | 'detailed' {
  const source = useMemo(() => resolvePerformanceSource(nativeEntry, props), [nativeEntry, props])
  const mode = useSyncExternalStore(source.subscribe, source.getSnapshot)
  return mode === 'compact' ? 'compact' : 'detailed'
}

function NativeDockDelegate({ ctx, entry, props }: {
  ctx: Context
  entry: SlotEntryLike
  props: Record<string, unknown>
}) {
  const injected = useMemo(() => entry.inject?.(props) ?? {}, [entry, props])
  const extraHooks = useMemo(() => {
    const out: Record<string, unknown> = {}
    const hooks = (injected as { hooks?: Record<string, ObservableLike> }).hooks
    if (hooks && typeof hooks === 'object') {
      for (const [key, source] of Object.entries(hooks)) {
        if (source && typeof source.subscribe === 'function' && typeof source.getSnapshot === 'function') {
          out[`use${key.charAt(0).toUpperCase()}${key.slice(1)}`] = makeObservableHook(source)
        }
      }
    }
    const { hooks: _omitted, ...rest } = injected as Record<string, unknown>
    return { ...rest, ...out }
  }, [injected])

  const nativeT = useMemo(() => (
    entry.locale && typeof ctx.locale?.bind === 'function' ? ctx.locale.bind(entry.locale) : props.t
  ), [ctx, entry.locale, props.t])

  const Comp = entry.component
  return <Comp {...props} {...extraHooks} t={nativeT} />
}

function useSessionTelemetryContext(props: Pick<DockProps, 'useProjection' | 'useSession'>) {
  const runtime = props.useProjection(AGY_PROJECTION_KEY)
  const model = props.useProjection('modelSelection')
  const projected = props.useProjection(AGY_TELEMETRY_PROJECTION_NAME)
  const running = props.useSession?.(s => s.running) ?? false
  return { isAgy: projectedFamily(runtime, model) === 'agy-acp', projected, running }
}

export function createDockSlotComponents(ctx: Context) {
  function AgyOrNativeActivity(props: DockProps) {
    const { isAgy, projected, running } = useSessionTelemetryContext(props)
    const nativeEntry = findNativeDockEntry(ctx, 'activity')
    const mode = usePerformanceMode(nativeEntry, props as unknown as Record<string, unknown>)
    const telemetry = useAgyTelemetry(props.sessionId, projected, running, isAgy)
    if (!isAgy) return nativeEntry ? <NativeDockDelegate ctx={ctx} entry={nativeEntry} props={props as unknown as Record<string, unknown>} /> : null
    return <AgyActivityPill telemetry={telemetry} compact={mode === 'compact'} useDocumentPortal={props.useDocumentPortal} t={props.t} />
  }

  function AgyOrNativeUsage(props: DockProps) {
    const { isAgy, projected, running } = useSessionTelemetryContext(props)
    const nativeEntry = findNativeDockEntry(ctx, 'usage')
    const mode = usePerformanceMode(nativeEntry, props as unknown as Record<string, unknown>)
    const telemetry = useAgyTelemetry(props.sessionId, projected, running, isAgy)
    if (!isAgy) return nativeEntry ? <NativeDockDelegate ctx={ctx} entry={nativeEntry} props={props as unknown as Record<string, unknown>} /> : null
    return <AgyUsagePill telemetry={telemetry} compact={mode === 'compact'} useDocumentPortal={props.useDocumentPortal} t={props.t} />
  }

  function AgyContextDock(props: DockProps) {
    const { isAgy, projected, running } = useSessionTelemetryContext(props)
    const telemetry = useAgyTelemetry(props.sessionId, projected, running, isAgy)
    if (!isAgy) return null
    return <AgyContextRing telemetry={telemetry} useDocumentPortal={props.useDocumentPortal} t={props.t} />
  }

  function AgyTurnTailTelemetry(props: TurnTailProps) {
    const { isAgy, projected, running } = useSessionTelemetryContext(props)
    const nativeEntry = findNativeDockEntry(ctx, 'usage') ?? findNativeDockEntry(ctx, 'activity')
    const mode = usePerformanceMode(nativeEntry, props as unknown as Record<string, unknown>)
    const telemetry = useAgyTelemetry(props.sessionId, projected, running, isAgy)
    if (!isAgy || mode === 'compact') return null
    const turnUsage = findTurnTelemetry(telemetry, props.turn.turn)
    if (!turnUsage) return null
    return <TurnTelemetryBadge turnUsage={turnUsage} useDocumentPortal={props.useDocumentPortal} t={props.t} />
  }

  return { AgyOrNativeActivity, AgyOrNativeUsage, AgyContextDock, AgyTurnTailTelemetry }
}

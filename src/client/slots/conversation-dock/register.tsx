import { useMemo, useSyncExternalStore, type ReactNode } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import {
  AGY_PROJECTION_KEY,
  AGY_TELEMETRY_PROJECTION_NAME,
  PLUGIN_ID,
} from '../../../shared/constants.js'
import { projectedFamily } from '../../features/engine-toggle/session.js'
import type { EngineStore } from '../../features/engine-toggle/store.js'
import { findTurnTelemetry } from '../../features/telemetry/format.js'
import {
  AgyActivityPill,
  AgyContextRing,
  AgyUsagePill,
  useAgyTelemetry,
} from '../../features/telemetry/TelemetryDockPills.js'
import { TurnTelemetryBadge } from '../../features/telemetry/TurnTelemetryBadge.js'
import { LOCALE_NS } from '../../messages.js'

type DockProps = PropsRuntime<'conversation.composer.dock'> & PropsLocale<typeof LOCALE_NS>
type TurnTailProps = PropsRuntime<'conversation.chat.turnTail'> & PropsLocale<typeof LOCALE_NS>

interface ObservableLike<T = unknown> {
  getSnapshot(): T
  subscribe(listener: () => void): () => void
}

interface SlotEntryLike {
  readonly component: (props: Record<string, unknown>) => ReactNode
  readonly options: { readonly id?: string; readonly priority?: number }
  readonly locale?: string
  readonly inject?: (standard: Record<string, unknown>) => Record<string, unknown>
}

const hookSelectorCache = new WeakMap<ObservableLike, <R>(selector: (value: unknown) => R) => R>()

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

function hookPropName(name: string): string {
  return `use${name.charAt(0).toUpperCase()}${name.slice(1)}`
}

function findNativeDockEntry(ctx: Context, id: 'activity' | 'usage'): SlotEntryLike | undefined {
  const slotsApi = ctx.slots as unknown as { entries?: (key: string) => readonly SlotEntryLike[] }
  if (typeof slotsApi.entries !== 'function') return undefined
  return slotsApi
    .entries('conversation.composer.dock')
    .find(entry => entry.options?.id === id && (entry.options.priority ?? 0) > -1)
}

function readPerformanceMode(nativeEntry: SlotEntryLike | undefined, props: Record<string, unknown>): 'compact' | 'detailed' {
  const injected = nativeEntry?.inject?.(props)
  const hooks = injected && typeof injected === 'object' ? (injected as { hooks?: Record<string, unknown> }).hooks : undefined
  const perfSource = hooks?.performanceUsage as ObservableLike<'compact' | 'detailed'> | undefined
  if (!perfSource || typeof perfSource.subscribe !== 'function' || typeof perfSource.getSnapshot !== 'function') {
    return 'detailed'
  }
  return makeObservableHook(perfSource)(val => val === 'compact' ? 'compact' : 'detailed')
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
          out[hookPropName(key)] = makeObservableHook(source)
        }
      }
    }
    const { hooks: _omitted, ...rest } = injected as Record<string, unknown>
    return { ...rest, ...out }
  }, [injected])

  const nativeT = useMemo(() => {
    if (entry.locale && typeof ctx.locale?.bind === 'function') {
      return ctx.locale.bind(entry.locale)
    }
    return props.t
  }, [ctx, entry.locale, props.t])

  const Comp = entry.component
  return <Comp {...props} {...extraHooks} t={nativeT} />
}

function useSessionTelemetryContext(props: Pick<DockProps, 'useProjection' | 'useSession'>) {
  const runtime = props.useProjection(AGY_PROJECTION_KEY)
  const model = props.useProjection('modelSelection')
  const projected = props.useProjection(AGY_TELEMETRY_PROJECTION_NAME)
  const running = props.useSession?.(s => s.running) ?? false
  const isAgy = projectedFamily(runtime, model) === 'agy-acp'
  return { isAgy, projected, running }
}

export function registerConversationDockSlot(ctx: Context, engine: EngineStore): void {
  function AgyOrNativeActivity(props: DockProps) {
    const { isAgy, projected, running } = useSessionTelemetryContext(props)
    const nativeEntry = findNativeDockEntry(ctx, 'activity')
    const mode = readPerformanceMode(nativeEntry, props as unknown as Record<string, unknown>)
    const telemetry = useAgyTelemetry(props.sessionId, projected, running, isAgy)

    if (!isAgy) {
      if (!nativeEntry) return null
      return <NativeDockDelegate ctx={ctx} entry={nativeEntry} props={props as unknown as Record<string, unknown>} />
    }
    return (
      <AgyActivityPill
        telemetry={telemetry}
        compact={mode === 'compact'}
        useDocumentPortal={props.useDocumentPortal}
        t={props.t}
      />
    )
  }

  function AgyOrNativeUsage(props: DockProps) {
    const { isAgy, projected, running } = useSessionTelemetryContext(props)
    const nativeEntry = findNativeDockEntry(ctx, 'usage')
    const mode = readPerformanceMode(nativeEntry, props as unknown as Record<string, unknown>)
    const telemetry = useAgyTelemetry(props.sessionId, projected, running, isAgy)

    if (!isAgy) {
      if (!nativeEntry) return null
      return <NativeDockDelegate ctx={ctx} entry={nativeEntry} props={props as unknown as Record<string, unknown>} />
    }
    return (
      <AgyUsagePill
        telemetry={telemetry}
        compact={mode === 'compact'}
        useDocumentPortal={props.useDocumentPortal}
        t={props.t}
      />
    )
  }

  function AgyContextDock(props: DockProps) {
    const { isAgy, projected, running } = useSessionTelemetryContext(props)
    const telemetry = useAgyTelemetry(props.sessionId, projected, running, isAgy)
    if (!isAgy) return null
    return (
      <AgyContextRing
        telemetry={telemetry}
        useDocumentPortal={props.useDocumentPortal}
        t={props.t}
      />
    )
  }

  function AgyTurnTailTelemetry(props: TurnTailProps) {
    const { isAgy, projected, running } = useSessionTelemetryContext(props)
    const nativeEntry = findNativeDockEntry(ctx, 'usage') ?? findNativeDockEntry(ctx, 'activity')
    const mode = readPerformanceMode(nativeEntry, props as unknown as Record<string, unknown>)
    const telemetry = useAgyTelemetry(props.sessionId, projected, running, isAgy)

    if (!isAgy || mode === 'compact') return null
    const turnUsage = findTurnTelemetry(telemetry, props.turn.turn)
    if (!turnUsage) return null
    return (
      <TurnTelemetryBadge
        turnUsage={turnUsage}
        useDocumentPortal={props.useDocumentPortal}
        t={props.t}
      />
    )
  }

  ctx.effect(() => {
    let disposeInjects: Array<() => void> = []
    let mounted = false

    const disposeSlots = () => {
      for (const dispose of disposeInjects.splice(0).reverse()) {
        try {
          dispose()
        } catch {
          // ignore disposal failures during teardown
        }
      }
      mounted = false
    }

    // Track engine.telemetryPluginEnabled reactively so disabled submodule leaves native dock 100% untouched.
    const sync = () => {
      const enabled = engine.getSnapshot().telemetryPluginEnabled
      if (enabled && !mounted) {
        mounted = true
        const dDock = ctx.slots.inject('conversation.composer.dock', function* () {
          if (!engine.getSnapshot().telemetryPluginEnabled) return
          for (const entry of [
            { id: 'activity', order: 0, priority: -1, comp: AgyOrNativeActivity },
            { id: 'usage', order: 1, priority: -1, comp: AgyOrNativeUsage },
            { id: `${PLUGIN_ID}/context`, order: 2, priority: 0, comp: AgyContextDock },
          ] as const) {
            try {
              yield ctx.slots.register({
                name: 'conversation.composer.dock',
                id: entry.id,
                order: entry.order,
                priority: entry.priority,
                locale: LOCALE_NS,
              }, entry.comp)
            } catch (error) {
              ctx.logger?.warn?.(`agy-acp: telemetry dock slot ${entry.id} skipped: ${String(error)}`)
            }
          }
        })
        if (typeof dDock === 'function') disposeInjects.push(dDock)

        const dTurn = ctx.slots.inject('conversation.chat.turnTail', function* () {
          if (!engine.getSnapshot().telemetryPluginEnabled) return
          try {
            yield ctx.slots.register({
              name: 'conversation.chat.turnTail',
              id: `${PLUGIN_ID}/turn-telemetry`,
              order: 10,
              locale: LOCALE_NS,
            }, AgyTurnTailTelemetry)
          } catch (error) {
            ctx.logger?.warn?.(`agy-acp: telemetry turnTail slot skipped: ${String(error)}`)
          }
        })
        if (typeof dTurn === 'function') disposeInjects.push(dTurn)
      } else if (!enabled && mounted) {
        disposeSlots()
      }
    }

    const unsubscribe = engine.subscribe(sync)
    sync()
    return () => {
      unsubscribe()
      disposeSlots()
    }
  }, 'agy-acp: telemetry dock and turnTail slots')
}

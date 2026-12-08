/**
 * Engine-aware client gate for DSH's stock `ui-skill` `/` source.
 *
 * `dsh-client-ui-skill` caches DSH skills per session at scope birth before
 * blank-engine-carry or pre-Turn-1 engine switches run, and clears only on
 * `agent-preset/selected` / `plugin-manager/changed` / `connection/reset`.
 * This gate masks the stock `'skill'` source cleanly whenever a session is on
 * `'agy-acp'`, regardless of plugin mount order, without touching DSH core.
 *
 * @module client/features/agy-skills/ui-skill-gate
 */
import type { InputTriggerSource } from '@deepseek-ai/dsh-client-ui-input-trigger/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'

const CORDIS_ORIGINAL = Symbol.for('cordis.original')

export interface InputTriggerControllerLike {
  readonly deps?: { readonly sessionId?: SessionId }
  refreshLexicon?: () => void
  refreshOpenMenu?: () => void
}

export interface InputTriggersInternalLike {
  registerSource?: (src: InputTriggerSource) => () => void
  readonly live?: {
    readonly sources?: InputTriggerSource[]
    readonly controllers?: { readonly values?: Iterable<InputTriggerControllerLike> }
  }
}

export interface UiSkillGateHandle {
  warmStockIfNonAgy(sessionId: SessionId): void
  recomputeControllers(): void
  dispose(): void
}

function isStockSkillSource(src: InputTriggerSource | undefined): src is InputTriggerSource {
  return Boolean(src && src.trigger === '/' && src.name === 'skill')
}

function unwrapCordisService(service: InputTriggersInternalLike): InputTriggersInternalLike {
  let current: unknown = service
  for (let hop = 0; hop < 8 && current && typeof current === 'object'; hop += 1) {
    const inner = (current as Record<symbol, unknown>)[CORDIS_ORIGINAL]
    if (!inner || typeof inner !== 'object' || inner === current) break
    current = inner
  }
  return current as InputTriggersInternalLike
}

function patchMethod<T extends object, K extends keyof T>(
  target: T,
  prop: K,
  wrap: (orig: (...args: any[]) => any) => unknown,
): (() => void) | undefined {
  const ownDesc = Object.getOwnPropertyDescriptor(target, prop)
  if (ownDesc && !ownDesc.configurable) return undefined
  const current = Reflect.get(target, prop)
  if (typeof current !== 'function') return undefined

  const wrapped = wrap(current as (...args: any[]) => any)
  Object.defineProperty(target, prop, {
    value: wrapped,
    writable: true,
    enumerable: ownDesc ? ownDesc.enumerable : false,
    configurable: true,
  })

  return () => {
    const activeDesc = Object.getOwnPropertyDescriptor(target, prop)
    if (activeDesc?.value !== wrapped) return
    if (ownDesc) {
      Object.defineProperty(target, prop, ownDesc)
    } else {
      Reflect.deleteProperty(target, prop)
    }
  }
}

export function installUiSkillGate(
  service: InputTriggersInternalLike | undefined,
  isAgySession: (sessionId: SessionId) => boolean,
): UiSkillGateHandle {
  if (!service) {
    return {
      warmStockIfNonAgy: () => {},
      recomputeControllers: () => {},
      dispose: () => {},
    }
  }

  const rawService = unwrapCordisService(service)
  const gatedSources = new Set<InputTriggerSource>()
  const restorers: Array<() => void> = []
  let disposed = false

  const recomputeControllers = (): void => {
    const controllers = rawService.live?.controllers?.values
    if (!controllers) return
    for (const controller of controllers) {
      try {
        controller.refreshLexicon?.()
        controller.refreshOpenMenu?.()
      } catch {
        // ignore transient controller errors during live roster refresh
      }
    }
  }

  const gateSource = (src: InputTriggerSource): void => {
    if (disposed || !isStockSkillSource(src) || gatedSources.has(src)) return
    gatedSources.add(src)

    const patches = [
      patchMethod(src, 'candidates', (origCandidates) => async function (this: unknown, session: { sessionId: SessionId }, req: unknown) {
        if (isAgySession(session.sessionId)) return []
        return origCandidates.call(this, session, req)
      }),
      patchMethod(src, 'warm', (origWarm) => function (this: unknown, session: { sessionId: SessionId }) {
        if (isAgySession(session.sessionId)) return
        return origWarm.call(this, session)
      }),
      patchMethod(src, 'lexicon', (origLexicon) => function (this: unknown, session: { sessionId: SessionId }) {
        if (isAgySession(session.sessionId)) return undefined
        return origLexicon.call(this, session)
      }),
      patchMethod(src, 'openReference', (origOpenReference) => function (this: unknown, session: { sessionId: SessionId }, reference: unknown) {
        if (isAgySession(session.sessionId)) return false
        return origOpenReference.call(this, session, reference)
      }),
    ]

    for (const restore of patches) {
      if (restore) restorers.push(restore)
    }
  }

  const existing = rawService.live?.sources
  if (Array.isArray(existing)) {
    for (const src of existing) gateSource(src)
  }

  const restoreRegister = patchMethod(
    rawService,
    'registerSource',
    (origRegister) => function (this: unknown, src: InputTriggerSource): () => void {
      gateSource(src)
      return origRegister.call(this, src)
    },
  )
  if (restoreRegister) restorers.push(restoreRegister)

  recomputeControllers()

  const warmStockIfNonAgy = (sessionId: SessionId): void => {
    if (disposed || isAgySession(sessionId)) return
    for (const src of gatedSources) {
      try {
        src.warm?.({ sessionId })
      } catch {
        // ignore stock warm failure
      }
    }
  }

  const dispose = (): void => {
    if (disposed) return
    disposed = true
    const sourcesToRewarm = [...gatedSources]
    gatedSources.clear()
    for (const restore of restorers.splice(0).reverse()) {
      try {
        restore()
      } catch {
        // ignore restore errors during teardown
      }
    }
    const controllers = rawService.live?.controllers?.values
    if (controllers) {
      for (const controller of controllers) {
        const sid = controller.deps?.sessionId
        if (sid !== undefined) {
          for (const src of sourcesToRewarm) {
            try {
              src.warm?.({ sessionId: sid })
            } catch {
              // ignore stock warm failure during teardown
            }
          }
        }
      }
    }
    recomputeControllers()
  }

  return { warmStockIfNonAgy, recomputeControllers, dispose }
}

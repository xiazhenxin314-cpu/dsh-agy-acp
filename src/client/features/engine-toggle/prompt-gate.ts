/**
 * Client-side prompt gate that holds `remote.session.prompt` until any pending
 * blank-session engine carry or in-flight `/session-engine` mutation settles.
 *
 * Always fails open on caller abort, plugin teardown, or timeout so the composer
 * can never wedge permanently; the host route enforces the authoritative check.
 *
 * @module client/features/engine-toggle/prompt-gate
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { BlankEngineCarry } from './blank-engine-carry.js'
import type { MutationQueue } from './mutation-queue.js'

export interface PromptGateOptions {
  readonly isCarryPending: (sessionId: string) => boolean
  readonly isMutationPending: (sessionId: string) => boolean
  readonly waitForMutation: (sessionId: string) => Promise<void>
  readonly subscribe: (listener: () => void) => () => void
  readonly lifetimeSignal: AbortSignal
  readonly timeoutMs?: number
}

export interface PromptGate {
  awaitSessionReady(sessionId: string, signal?: AbortSignal): Promise<void>
}

export function createPromptGate(options: PromptGateOptions): PromptGate {
  const {
    isCarryPending,
    isMutationPending,
    waitForMutation,
    subscribe,
    lifetimeSignal,
    timeoutMs = 4000,
  } = options

  function awaitSessionReady(sessionId: string, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted || lifetimeSignal.aborted) return Promise.resolve()
    if (!isCarryPending(sessionId) && !isMutationPending(sessionId)) return Promise.resolve()

    return new Promise<void>((resolve) => {
      let settled = false
      let awaitingMutation: Promise<void> | undefined
      let unsubscribe: (() => void) | undefined
      let timer: ReturnType<typeof setTimeout> | undefined

      const done = () => {
        if (settled) return
        settled = true
        if (timer !== undefined) {
          clearTimeout(timer)
          timer = undefined
        }
        unsubscribe?.()
        unsubscribe = undefined
        signal?.removeEventListener('abort', done)
        lifetimeSignal.removeEventListener('abort', done)
        resolve()
      }

      const check = () => {
        if (settled) return
        if (signal?.aborted || lifetimeSignal.aborted) {
          done()
          return
        }
        if (isCarryPending(sessionId)) return
        if (isMutationPending(sessionId)) {
          const pending = waitForMutation(sessionId)
          if (pending !== awaitingMutation) {
            awaitingMutation = pending
            const resume = () => {
              if (awaitingMutation === pending) awaitingMutation = undefined
              check()
            }
            void pending.then(resume, resume)
          }
          return
        }
        done()
      }

      signal?.addEventListener('abort', done, { once: true })
      lifetimeSignal.addEventListener('abort', done, { once: true })
      if (Number.isFinite(timeoutMs)) {
        timer = setTimeout(done, Math.max(0, timeoutMs))
      }
      unsubscribe = subscribe(check)
      check()
    })
  }

  return { awaitSessionReady }
}

/** Convenience wiring for EngineStore without inflating store.ts line count. */
export function createStorePromptGate(
  getCarry: () => BlankEngineCarry | undefined,
  mutations: MutationQueue,
  lifetimeSignal: AbortSignal,
) {
  const listeners = new Set<() => void>()
  const notify = () => { for (const fn of [...listeners]) fn() }
  const gate = createPromptGate({
    isCarryPending: (id) => getCarry()?.isPending(id as SessionId) ?? false,
    isMutationPending: (id) => mutations.isPending(id as SessionId),
    waitForMutation: (id) => mutations.waitFor(id as SessionId),
    subscribe: (fn) => {
      listeners.add(fn)
      return () => { listeners.delete(fn) }
    },
    lifetimeSignal,
  })
  return { awaitSessionReady: gate.awaitSessionReady, notify }
}

type PromptRequestLike = { readonly sessionId?: unknown }
type PromptFn = (request: PromptRequestLike, signal?: AbortSignal) => Promise<unknown>

/**
 * Wraps the configurable read-only `prompt` getter on `remote.session` so each
 * outgoing prompt waits for pending engine carry / switch mutations to settle.
 */
export function installClientPromptGate(
  ctx: Context,
  awaitSessionReady: (sessionId: string, signal?: AbortSignal) => Promise<void>,
): void {
  ctx.inject(['remote.session'], (scope) => {
    scope.effect(() => {
      const remoteSession = scope.remote?.session
      if (!remoteSession) return () => {}
      const origDesc = Object.getOwnPropertyDescriptor(remoteSession, 'prompt')
      if (!origDesc || !origDesc.configurable) return () => {}
      const readOrig = (): PromptFn | undefined =>
        (origDesc.get ? origDesc.get.call(remoteSession) : origDesc.value) as PromptFn | undefined
      let uninstalled = false
      const wrappedGet = () => {
        const orig = readOrig()
        if (uninstalled || typeof orig !== 'function') return orig
        return async (request: PromptRequestLike, signal?: AbortSignal) => {
          if (!uninstalled && request?.sessionId) {
            await awaitSessionReady(String(request.sessionId), signal)
          }
          return orig.call(remoteSession, request, signal)
        }
      }
      Object.defineProperty(remoteSession, 'prompt', {
        configurable: true,
        enumerable: origDesc.enumerable ?? true,
        get: wrappedGet,
      })
      return () => {
        uninstalled = true
        if (Object.getOwnPropertyDescriptor(remoteSession, 'prompt')?.get === wrappedGet) {
          Object.defineProperty(remoteSession, 'prompt', origDesc)
        }
      }
    }, 'agy-acp: client prompt gate')
  })
}

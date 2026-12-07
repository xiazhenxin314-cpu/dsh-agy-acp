/**
 * One serialized mutation lane per session for engine writes.
 *
 * `switchEngine` and `selectAgyModel` share this queue, so the client can never
 * put two `/session-engine` POSTs in flight for the same session. The lane is
 * registered before the task starts and the task starts in a microtask, after the
 * caller has returned: a mutation can therefore never re-enter a starting task or
 * publish its optimistic overlay in the middle of a render. A failing task does
 * not wedge the lane: the next task starts once the previous one settles.
 *
 * @module client/features/engine-toggle/mutation-queue
 */
import type { SessionId } from '@deepseek-ai/dsh-session/types'

export interface MutationQueue {
  run<T>(sessionId: SessionId, task: () => Promise<T>): Promise<T>
  isPending(sessionId: SessionId): boolean
  waitFor(sessionId: SessionId): Promise<void>
}

export function createMutationQueue(): MutationQueue {
  const lanes = new Map<string, Promise<void>>()
  return {
    run: (sessionId, task) => {
      const key = String(sessionId)
      const previous = lanes.get(key) ?? Promise.resolve()
      const next = previous.then(task, task)
      const settled = next.then(() => undefined, () => undefined)
      lanes.set(key, settled)
      void settled.then(() => { if (lanes.get(key) === settled) lanes.delete(key) })
      return next
    },
    isPending: (sessionId) => lanes.has(String(sessionId)),
    waitFor: (sessionId) => lanes.get(String(sessionId)) ?? Promise.resolve(),
  }
}
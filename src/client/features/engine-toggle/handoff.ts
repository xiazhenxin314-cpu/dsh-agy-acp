/**
 * Composer-chrome state between two main-view sessions.
 *
 * Navigation briefly retains both sessions, so no single session owns the
 * composer. Keeping the previous family here was what let an AGY session keep
 * hiding (or a DSH session keep showing) the other engine's seat.
 *
 * @module client/features/engine-toggle/handoff
 */
import type { EngineSnapshot } from './store-helpers.js'

export function handoffResetPatch(): Partial<EngineSnapshot> {
  return {
    sessionId: undefined,
    runtime: undefined,
    family: 'dsh',
    handoff: true,
    optimistic: undefined,
    sessionCordis: undefined,
    cordisSaving: false,
    cordisError: false,
  }
}

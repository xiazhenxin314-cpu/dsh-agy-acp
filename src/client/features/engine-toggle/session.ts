import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { ModelSelectionProjection } from '@deepseek-ai/dsh-agent/types'
import type { AgyRuntimeProjectionView } from '../../../shared/contracts.js'
import { familyOfProvider } from '../../../shared/family.js'

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    agyAcpRuntime: AgyRuntimeProjectionView
  }
}

/** null means a handoff is in progress; undefined means no Session is open. */
export function mainSessionRetention(list: SessionListState) {
  let id: SessionListState['ids'][number] | undefined
  for (const row of Object.values(list.byId)) {
    if ((row.retainedBy.mainView ?? 0) <= 0) continue
    if (id !== undefined) return null
    id = row.id
  }
  return id
}

export function mainSessionId(list: SessionListState) {
  // Navigation briefly holds both retains; don't route a click to the previous session.
  return mainSessionRetention(list) ?? undefined
}

export function projectedFamily(
  runtime?: AgyRuntimeProjectionView,
  model?: ModelSelectionProjection,
  fallbackProvider?: string | null,
) {
  return runtime?.family ?? familyOfProvider((model?.next ?? model?.lastUsed)?.provider ?? fallbackProvider)
}

/**
 * Client HTTP helpers for `@xiaoxia/dsh-agy-acp/bridge` (`/api/agy-acp-bridge/*`).
 *
 * @module client/features/bridge-settings/bridge-api
 */
import {
  API_BRIDGE_CONFIG_PATH,
  API_BRIDGE_FILES_PATH,
  API_BRIDGE_STATE_PATH,
  type BridgeFilesResponse,
  type BridgeStateResponse,
  type UpdateBridgeConfigRequest,
} from '../../../shared/bridge-contracts.js'

export async function fetchBridgeState(): Promise<BridgeStateResponse | null> {
  try {
    const res = await fetch(API_BRIDGE_STATE_PATH, { credentials: 'same-origin' })
    if (res.status === 404) return null
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return (await res.json()) as BridgeStateResponse
  } catch {
    return null
  }
}

export async function updateBridgeConfig(patch: UpdateBridgeConfigRequest): Promise<BridgeStateResponse> {
  const res = await fetch(API_BRIDGE_CONFIG_PATH, {
    // Web portal deployments may reject PUT; the bridge handles POST identically.
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  })
  if (!res.ok) {
    const body = await res.json().catch(() => ({})) as { error?: string }
    throw new Error(body.error || `HTTP ${res.status}`)
  }
  return (await res.json()) as BridgeStateResponse
}

export async function fetchBridgeFiles(dir?: string): Promise<BridgeFilesResponse> {
  const query = dir ? `?dir=${encodeURIComponent(dir)}` : ''
  const res = await fetch(`${API_BRIDGE_FILES_PATH}${query}`, { credentials: 'same-origin' })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return (await res.json()) as BridgeFilesResponse
}

/** Manages Antigravity auth status, Google OAuth login drawer, callback submission, logout, and active-tab polling. */
import type { Context } from '@deepseek-ai/cordis'
import {
  API_AUTH_CALLBACK_PATH,
  API_AUTH_LOGIN_PATH,
  API_AUTH_LOGOUT_PATH,
  API_AUTH_STATUS_PATH,
} from '../../../shared/constants.js'
import type { AgyAuthStatus } from '../../../shared/contracts.js'
import { createState } from '../../state.js'
import type { EngineStore } from '../engine-toggle/store.js'

export interface AuthPanelState {
  authStatus?: AgyAuthStatus
  busyAction: 'idle' | 'refresh' | 'login' | 'callback' | 'logout'
  actionError?: 'loginFailed' | 'callbackFailed' | 'logoutFailed'
  errorDetail?: string
  logoutConfirming: boolean
  copiedCli: boolean
}

function extractAuthStatus(payload: unknown): AgyAuthStatus | undefined {
  if (typeof payload !== 'object' || payload === null) return undefined
  const record = payload as Record<string, unknown>
  if ('authStatus' in record && typeof record.authStatus === 'object' && record.authStatus !== null) {
    return extractAuthStatus(record.authStatus)
  }
  if (typeof record.signedIn === 'boolean') return payload as AgyAuthStatus
  return undefined
}

function extractErrorMessage(payload: unknown): string | undefined {
  if (typeof payload !== 'object' || payload === null) return undefined
  const record = payload as Record<string, unknown>
  if (typeof record.error === 'string' && record.error.trim()) return record.error
  if (typeof record.loginError === 'string' && record.loginError.trim()) return record.loginError
  return undefined
}

export function createAuthStore(ctx: Context, engine: EngineStore) {
  const initial = engine.getSnapshot().status?.authStatus
  const state = createState<AuthPanelState>({
    authStatus: initial,
    busyAction: 'idle',
    logoutConfirming: false,
    copiedCli: false,
  })
  const lifetime = new AbortController()
  let lastSyncedFromEngine = initial
  let pollingActive = false
  let pollTimer: ReturnType<typeof setInterval> | undefined
  let copyTimer: ReturnType<typeof setTimeout> | undefined
  let inFlightPoll = false

  const patch = (next: Partial<AuthPanelState>) => state.set({ ...state.getSnapshot(), ...next })

  function applyAuthStatus(next: AgyAuthStatus) {
    lastSyncedFromEngine = next
    patch({
      authStatus: next,
      ...(next.signedIn ? { actionError: undefined, errorDetail: undefined } : {}),
    })
    engine.patchAuthStatus(next)
  }

  function stopTimer() {
    if (pollTimer !== undefined) {
      clearInterval(pollTimer)
      pollTimer = undefined
    }
  }

  function syncTimer() {
    const shouldPoll = pollingActive && !lifetime.signal.aborted && state.getSnapshot().authStatus?.loginState === 'pending'
    if (!shouldPoll) {
      stopTimer()
      return
    }
    if (pollTimer !== undefined) return
    pollTimer = setInterval(() => {
      void pollOnce()
    }, 2000)
  }

  async function pollOnce() {
    if (inFlightPoll || lifetime.signal.aborted) return
    inFlightPoll = true
    try {
      const response = await fetch(API_AUTH_STATUS_PATH, { signal: lifetime.signal, credentials: 'same-origin' })
      if (!response.ok) return
      const payload = await response.json() as unknown
      const next = extractAuthStatus(payload)
      if (!next || lifetime.signal.aborted) return
      const prev = state.getSnapshot().authStatus
      applyAuthStatus(next)
      if (next.loginState !== 'pending') {
        stopTimer()
        if (next.signedIn && !prev?.signedIn) void engine.refreshStatus()
      }
    } catch {
      // Transient polling errors are ignored until the user triggers an explicit action.
    } finally {
      inFlightPoll = false
    }
  }

  ctx.effect(() => {
    const unsubscribe = engine.subscribe(() => {
      const next = engine.getSnapshot().status?.authStatus
      if (next && next !== lastSyncedFromEngine) {
        lastSyncedFromEngine = next
        patch({ authStatus: next })
        syncTimer()
      }
    })
    return () => {
      unsubscribe()
      stopTimer()
      if (copyTimer !== undefined) clearTimeout(copyTimer)
      lifetime.abort()
    }
  }, 'agy-acp: auth store lifecycle')

  function setPollingActive(active: boolean) {
    pollingActive = active
    syncTimer()
  }

  async function refresh() {
    if (lifetime.signal.aborted || state.getSnapshot().busyAction !== 'idle') return
    patch({ busyAction: 'refresh', actionError: undefined, errorDetail: undefined })
    try {
      const authResp = await fetch(`${API_AUTH_STATUS_PATH}?refresh=1`, { signal: lifetime.signal, credentials: 'same-origin' })
      if (authResp.ok) {
        const next = extractAuthStatus(await authResp.json())
        if (next && !lifetime.signal.aborted) applyAuthStatus(next)
      }
      await engine.refreshStatus()
    } catch {
      // Refresh falls back to engine.statusFailed handling.
    } finally {
      if (!lifetime.signal.aborted) {
        patch({ busyAction: 'idle' })
        syncTimer()
      }
    }
  }

  async function login() {
    if (lifetime.signal.aborted || state.getSnapshot().busyAction !== 'idle') return
    patch({ busyAction: 'login', actionError: undefined, errorDetail: undefined, logoutConfirming: false })
    try {
      const response = await fetch(API_AUTH_LOGIN_PATH, {
        method: 'POST',
        credentials: 'same-origin',
        signal: lifetime.signal,
      })
      const payload = await response.json().catch(() => undefined) as unknown
      const next = extractAuthStatus(payload)
      if (!response.ok) {
        if (!lifetime.signal.aborted) {
          if (next) applyAuthStatus(next)
          patch({
            busyAction: 'idle',
            actionError: 'loginFailed',
            errorDetail: extractErrorMessage(payload),
          })
        }
        return
      }
      if (!lifetime.signal.aborted) {
        if (next) applyAuthStatus(next)
        patch({
          busyAction: 'idle',
          actionError: next?.loginState === 'error' ? 'loginFailed' : undefined,
          errorDetail: next?.loginError ?? undefined,
        })
        syncTimer()
      }
    } catch {
      if (!lifetime.signal.aborted) patch({ busyAction: 'idle', actionError: 'loginFailed' })
    }
  }

  async function submitCallback(rawUrl: string): Promise<boolean> {
    const callbackUrl = rawUrl.trim()
    if (!callbackUrl) {
      patch({ actionError: 'callbackFailed', errorDetail: undefined })
      return false
    }
    if (lifetime.signal.aborted || state.getSnapshot().busyAction !== 'idle') return false
    patch({ busyAction: 'callback', actionError: undefined, errorDetail: undefined })
    try {
      const response = await fetch(API_AUTH_CALLBACK_PATH, {
        method: 'POST',
        credentials: 'same-origin',
        signal: lifetime.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ callbackUrl }),
      })
      const payload = await response.json().catch(() => undefined) as unknown
      const next = extractAuthStatus(payload)
      if (!response.ok) {
        if (!lifetime.signal.aborted) {
          if (next) applyAuthStatus(next)
          patch({
            busyAction: 'idle',
            actionError: 'callbackFailed',
            errorDetail: extractErrorMessage(payload),
          })
        }
        return false
      }
      if (!lifetime.signal.aborted) {
        if (next) applyAuthStatus(next)
        patch({ busyAction: 'idle', actionError: undefined, errorDetail: undefined })
        syncTimer()
        void engine.refreshStatus()
      }
      return true
    } catch {
      if (!lifetime.signal.aborted) patch({ busyAction: 'idle', actionError: 'callbackFailed' })
      return false
    }
  }

  function requestLogout() {
    if (!lifetime.signal.aborted) patch({ logoutConfirming: true, actionError: undefined, errorDetail: undefined })
  }

  function cancelLogout() {
    if (!lifetime.signal.aborted) patch({ logoutConfirming: false })
  }

  async function confirmLogout() {
    if (lifetime.signal.aborted || state.getSnapshot().busyAction !== 'idle') return
    patch({ busyAction: 'logout', actionError: undefined, errorDetail: undefined })
    try {
      const response = await fetch(API_AUTH_LOGOUT_PATH, {
        method: 'POST',
        credentials: 'same-origin',
        signal: lifetime.signal,
      })
      const payload = await response.json().catch(() => undefined) as unknown
      const next = extractAuthStatus(payload)
      if (!response.ok) {
        if (!lifetime.signal.aborted) {
          patch({
            busyAction: 'idle',
            logoutConfirming: false,
            actionError: 'logoutFailed',
            errorDetail: extractErrorMessage(payload),
          })
        }
        return
      }
      if (!lifetime.signal.aborted) {
        if (next) applyAuthStatus(next)
        patch({ busyAction: 'idle', logoutConfirming: false, actionError: undefined, errorDetail: undefined })
        stopTimer()
        void engine.refreshStatus()
      }
    } catch {
      if (!lifetime.signal.aborted) {
        patch({ busyAction: 'idle', logoutConfirming: false, actionError: 'logoutFailed' })
      }
    }
  }

  async function copyLoginCommand() {
    try {
      await navigator?.clipboard?.writeText('agy acp --login')
      if (lifetime.signal.aborted) return
      patch({ copiedCli: true })
      if (copyTimer !== undefined) clearTimeout(copyTimer)
      copyTimer = setTimeout(() => {
        if (!lifetime.signal.aborted) patch({ copiedCli: false })
      }, 2000)
    } catch {
      // Clipboard API may be absent or denied in headless/non-interactive contexts.
    }
  }

  return {
    getSnapshot: state.getSnapshot,
    subscribe: state.subscribe,
    setPollingActive,
    refresh,
    login,
    submitCallback,
    requestLogout,
    cancelLogout,
    confirmLogout,
    copyLoginCommand,
  }
}

export type AuthStore = ReturnType<typeof createAuthStore>

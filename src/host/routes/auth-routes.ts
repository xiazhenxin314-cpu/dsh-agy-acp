/**
 * Handles `/api/agy-acp/auth/*` HTTP routes (status, login, callback, logout).
 *
 * @module host/routes/auth-routes
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  API_AUTH_CALLBACK_PATH,
  API_AUTH_LOGIN_PATH,
  API_AUTH_LOGOUT_PATH,
  API_AUTH_STATUS_PATH,
} from '../../shared/constants.js'
import type { AuthCallbackRequest } from '../../shared/contracts.js'
import { AuthCallbackValidationError } from '../acp/auth-manager.js'
import {
  fallbackAuthStatus,
  isPlainRecord,
  readJsonBody,
  sendJson,
  type ApiRouteDeps,
} from './helpers.js'

export async function handleAgyAuthRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  url: URL,
  deps: ApiRouteDeps,
): Promise<boolean> {
      if (req.method === 'GET' && pathname === API_AUTH_STATUS_PATH) {
        if (!deps.authManager) {
          sendJson(res, 200, fallbackAuthStatus((deps.config.accountRemark?.get?.() ?? '')))
          return true
        }
        const force = url.searchParams.get('refresh') === '1' || url.searchParams.get('force') === 'true'
        const status = await deps.authManager.getStatus(force)
        sendJson(res, 200, status)
        return true
      }

      if (req.method === 'POST' && pathname === API_AUTH_LOGIN_PATH) {
        if (!deps.authManager) {
          sendJson(res, 503, { error: 'Auth manager unavailable' })
          return true
        }
        const status = await deps.authManager.startLogin()
        sendJson(res, 200, status)
        return true
      }

      if (req.method === 'POST' && pathname === API_AUTH_CALLBACK_PATH) {
        if (!deps.authManager) {
          sendJson(res, 503, { error: 'Auth manager unavailable' })
          return true
        }
        let rawBody: unknown
        try {
          rawBody = await readJsonBody(req)
        } catch (err) {
          sendJson(res, 400, { error: err instanceof Error ? err.message : 'Invalid JSON' })
          return true
        }
        const payload = isPlainRecord(rawBody) ? (rawBody as unknown as AuthCallbackRequest) : null
        const codeOrUrl = typeof payload?.code === 'string'
          ? payload.code
          : typeof payload?.callbackUrl === 'string'
            ? payload.callbackUrl
            : ''
        if (!codeOrUrl.trim()) {
          sendJson(res, 400, { error: 'Authorization code or callbackUrl is required' })
          return true
        }
        try {
          const status = await deps.authManager.submitCallbackUrl(codeOrUrl)
          sendJson(res, 200, status)
        } catch (err) {
          if (err instanceof AuthCallbackValidationError) {
            sendJson(res, 400, { error: err.message })
            return true
          }
          sendJson(res, 502, { error: err instanceof Error ? err.message : 'Failed to complete OAuth callback' })
        }
        return true
      }

      if (req.method === 'POST' && pathname === API_AUTH_LOGOUT_PATH) {
        if (!deps.authManager) {
          sendJson(res, 503, { error: 'Auth manager unavailable' })
          return true
        }
        try {
          const status = await deps.authManager.logout()
          sendJson(res, 200, status)
        } catch (err) {
          sendJson(res, 500, { error: err instanceof Error ? err.message : 'Logout failed' })
        }
        return true
      }

  return false
}

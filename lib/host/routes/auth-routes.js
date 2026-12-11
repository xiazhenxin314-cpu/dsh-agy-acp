import { API_AUTH_CALLBACK_PATH, API_AUTH_LOGIN_PATH, API_AUTH_LOGOUT_PATH, API_AUTH_STATUS_PATH, } from '../../shared/constants.js';
import { AuthCallbackValidationError } from '../acp/auth-manager.js';
import { fallbackAuthStatus, isPlainRecord, isOwnerPeer, readJsonBody, sanitizeMessage, sendJson, } from './helpers.js';
/**
 * Record that one auth step failed. Only this stable context is logged: a
 * thrown Host error or child-process line can carry callback data, tokens, or
 * login output that must not reach a log either.
 */
function logAuthFailure(deps, what) {
    deps.ctx.logger?.warn?.(`dsh-agy-acp: ${what}`);
}
export async function handleAgyAuthRoutes(req, res, pathname, url, deps, peer) {
    // Re-checked here rather than only at the caller: this handler is exported
    // and must deny on its own if invoked without an owner admission.
    if (!isOwnerPeer(peer)) {
        sendJson(res, 403, { error: 'Forbidden' });
        return true;
    }
    if (req.method === 'GET' && pathname === API_AUTH_STATUS_PATH) {
        if (!deps.authManager) {
            sendJson(res, 200, fallbackAuthStatus((deps.config.accountRemark?.get?.() ?? '')));
            return true;
        }
        const force = url.searchParams.get('refresh') === '1' || url.searchParams.get('force') === 'true';
        try {
            sendJson(res, 200, await deps.authManager.getStatus(force));
        }
        catch {
            logAuthFailure(deps, 'auth status failed');
            sendJson(res, 502, { error: 'Auth status unavailable' });
        }
        return true;
    }
    if (req.method === 'POST' && pathname === API_AUTH_LOGIN_PATH) {
        if (!deps.authManager) {
            sendJson(res, 503, { error: 'Auth manager unavailable' });
            return true;
        }
        try {
            sendJson(res, 200, await deps.authManager.startLogin());
        }
        catch {
            logAuthFailure(deps, 'auth login failed');
            sendJson(res, 502, { error: 'Failed to start login' });
        }
        return true;
    }
    if (req.method === 'POST' && pathname === API_AUTH_CALLBACK_PATH) {
        if (!deps.authManager) {
            sendJson(res, 503, { error: 'Auth manager unavailable' });
            return true;
        }
        let rawBody;
        try {
            rawBody = await readJsonBody(req);
        }
        catch (err) {
            sendJson(res, 400, { error: sanitizeMessage(err instanceof Error ? err.message : '', 'Invalid JSON') });
            return true;
        }
        const payload = isPlainRecord(rawBody) ? rawBody : null;
        const codeOrUrl = typeof payload?.code === 'string'
            ? payload.code
            : typeof payload?.callbackUrl === 'string'
                ? payload.callbackUrl
                : '';
        if (!codeOrUrl.trim()) {
            sendJson(res, 400, { error: 'Authorization code or callbackUrl is required' });
            return true;
        }
        try {
            sendJson(res, 200, await deps.authManager.submitCallbackUrl(codeOrUrl));
        }
        catch (err) {
            if (err instanceof AuthCallbackValidationError) {
                sendJson(res, 400, { error: sanitizeMessage(err.message, 'Invalid authorization callback') });
                return true;
            }
            logAuthFailure(deps, 'auth callback failed');
            sendJson(res, 502, { error: 'Failed to complete OAuth callback' });
        }
        return true;
    }
    if (req.method === 'POST' && pathname === API_AUTH_LOGOUT_PATH) {
        if (!deps.authManager) {
            sendJson(res, 503, { error: 'Auth manager unavailable' });
            return true;
        }
        try {
            sendJson(res, 200, await deps.authManager.logout());
        }
        catch {
            logAuthFailure(deps, 'auth logout failed');
            sendJson(res, 500, { error: 'Logout failed' });
        }
        return true;
    }
    return false;
}
//# sourceMappingURL=auth-routes.js.map
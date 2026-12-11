import { API_THEMES_CONFIG_PATH, API_THEMES_PREFIX, API_THEMES_STATUS_PATH, } from '../../shared/constants.js';
import { getOptionalService } from '../service-lookup.js';
import { isOwnerPeer, readJsonRecord, sanitizeMessage, sendJson } from './helpers.js';
function sendStatus(res, deps) {
    const body = { ...deps.writer.snapshot(), enabled: true };
    sendJson(res, 200, body);
}
async function handleConfigPost(req, res, deps) {
    const payload = await readJsonRecord(req, res);
    if (!payload)
        return;
    const result = await deps.writer.write(payload);
    if (result.status !== 200 || !result.snapshot) {
        return sendJson(res, result.status, { error: sanitizeMessage(result.error, 'Failed to persist theme config') });
    }
    // A config reply is the flat snapshot; only the status route marks the engine live.
    const body = { ...result.snapshot };
    sendJson(res, 200, body);
}
async function dispatch(req, res, deps, url) {
    if (req.method === 'GET' && url.pathname === API_THEMES_STATUS_PATH)
        return sendStatus(res, deps);
    if (req.method === 'POST' && url.pathname === API_THEMES_CONFIG_PATH)
        return handleConfigPost(req, res, deps);
    sendJson(res, 404, { error: 'Not found' });
}
export function registerThemesWebRoutes(deps) {
    const webServer = getOptionalService(deps.ctx, 'webServer');
    if (!webServer)
        return () => { };
    return webServer.register({
        kind: 'prefix',
        path: API_THEMES_PREFIX,
        auth: 'required',
        handler: async (req, res, peer) => {
            // Same admission as every plugin endpoint: the local owner only.
            if (!isOwnerPeer(peer))
                return sendJson(res, 403, { error: 'Forbidden' });
            try {
                const url = new URL(req.url ?? '/', 'http://localhost');
                return await dispatch(req, res, deps, url);
            }
            catch (err) {
                deps.ctx.logger?.warn?.('dsh-agy-acp-themes: route failed:', err);
                if (res.headersSent) {
                    if (!res.writableEnded)
                        res.destroy();
                    return;
                }
                sendJson(res, 503, { error: 'Endpoint temporarily unavailable' });
            }
        },
    });
}
//# sourceMappingURL=themes-api.js.map
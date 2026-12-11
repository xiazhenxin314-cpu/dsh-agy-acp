import { ACP_SESSION_MODES, AGY_PROVIDER_ID, } from '../../shared/constants.js';
import { getAcpCommandsRevision, getAcpSessionAvailableModes, getAcpSessionMode, getLatestAcpCommands, } from '../acp/agent-link.js';
import { filterAgySkillCommands } from '../commands/command-helpers.js';
import { isAgySessionId } from '../commands/skill-catalog.js';
import { getActiveBridgeRuntime } from '../bridge-host.js';
import { getOptionalService } from '../service-lookup.js';
export const MAX_ACCOUNT_REMARK_LEN = 200;
/** Longest accepted engine, model, provider, or reasoning-effort token. */
export const MAX_ENGINE_FIELD_LEN = 200;
/** Longest accepted `sessionId` value. */
export const MAX_SESSION_ID_LEN = 200;
/** Control characters that never belong in a token, header, or log line. */
const UNSAFE_TEXT = /[\u0000-\u001f\u007f]/g;
/** Whether this Peer is the local owner; a missing Peer or any other Principal is denied. */
export function isOwnerPeer(peer) {
    return peer?.principal?.kind === 'owner';
}
/**
 * Public message safe to return to the Client or write to a header: strips
 * control characters, bounds the length, and falls back when unusable.
 */
export function sanitizeMessage(value, fallback, maxLen = 200) {
    if (typeof value !== 'string')
        return fallback;
    const text = value.replace(UNSAFE_TEXT, ' ').trim();
    if (!text)
        return fallback;
    return text.length > maxLen ? `${text.slice(0, maxLen - 1)}…` : text;
}
/** Trimmed, bounded, control-free token; `undefined` for anything else. */
export function readBoundedToken(value) {
    if (typeof value !== 'string')
        return undefined;
    const text = value.trim();
    if (!text || text.length > MAX_ENGINE_FIELD_LEN || /[\u0000-\u001f\u007f]/.test(text))
        return undefined;
    return text;
}
/** Trimmed, bounded, control-free session id; `undefined` for anything else. */
export function readSessionId(value) {
    if (typeof value !== 'string')
        return undefined;
    const text = value.trim();
    if (!text || text.length > MAX_SESSION_ID_LEN || /[\u0000-\u001f\u007f]/.test(text))
        return undefined;
    return text;
}
/** Read one JSON object body, answering the public 400 when the shape is wrong. */
export async function readJsonRecord(req, res) {
    let raw;
    try {
        raw = await readJsonBody(req);
    }
    catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : 'Invalid JSON' });
        return undefined;
    }
    if (!isPlainRecord(raw)) {
        sendJson(res, 400, { error: 'Request body must be a JSON object' });
        return undefined;
    }
    return raw;
}
/**
 * Config flags shared by the status payload and the POST /config response.
 * Theme and Hero copy settings belong to the ./themes entry and never appear here.
 */
export function readSharedConfigFields(deps) {
    return {
        cordisDefaultEnabled: getActiveBridgeRuntime()?.getCordisDefaultEnabled() ?? false,
        forwardWorkspaceInstructions: deps.config.forwardWorkspaceInstructions?.get?.() ?? true,
        acpPermissionMode: deps.config.acpPermissionMode?.get?.() ?? 'default',
        turboAutoApprove: deps.config.turboAutoApprove?.get?.() ?? false,
        hideHeroPresetInAgy: deps.config.hideHeroPresetInAgy?.get?.() ?? true,
        filterSidebarByEngine: deps.config.filterSidebarByEngine?.get?.() ?? false,
        accountRemark: deps.config.accountRemark?.get?.() ?? '',
    };
}
/** The configured snapshot every config-changing route echoes, never a fixed literal. */
export function readConfigSnapshot(deps) {
    return readSharedConfigFields(deps);
}
export async function resolveFallbackDshSelection(ctx) {
    try {
        const llm = getOptionalService(ctx, 'llm');
        if (!llm?.listProviders || !llm?.listModels)
            return null;
        for (const p of llm.listProviders()) {
            if (p.id === AGY_PROVIDER_ID)
                continue;
            const models = await llm.listModels(p.id).catch(() => []);
            const first = models[0];
            if (first)
                return { provider: p.id, model: first.id };
        }
    }
    catch {
        // ignore catalog discovery errors
    }
    return null;
}
export function sendJson(res, status, body) {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.end(JSON.stringify(body));
}
export async function readJsonBody(req) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        size += buf.length;
        if (size > 64 * 1024)
            throw new Error('Request body too large');
        chunks.push(buf);
    }
    const raw = Buffer.concat(chunks).toString('utf8').trim();
    return raw ? JSON.parse(raw) : {};
}
export function isPlainRecord(val) {
    return val !== null && typeof val === 'object' && !Array.isArray(val);
}
export function isAcpSessionMode(val) {
    return typeof val === 'string' && ACP_SESSION_MODES.includes(val);
}
export function fallbackAuthStatus(remark) {
    return {
        signedIn: false,
        accountEmail: null,
        tierName: null,
        tierId: null,
        quotaGroups: [],
        remark,
        loginState: 'idle',
        authUrl: null,
        loginError: null,
    };
}
export function emptyWorkbenchSnapshot(sessionId, acpSessionId) {
    return {
        sessionId,
        acpSessionId,
        coordinatorConversationId: null,
        mode: 'idle',
        swarmTitle: null,
        plan: null,
        members: [],
        board: [],
        subagents: [],
        updatedAt: Date.now(),
    };
}
/** Validators for the fields the main entry still owns. */
export const CONFIG_ENUM_VALIDATORS = [
    ['acpPermissionMode', isAcpSessionMode],
];
export function buildFallbackCommandsSnapshot(deps, sessionId) {
    const isAgy = Boolean(sessionId && deps.sessionStore && isAgySessionId({
        ctx: deps.ctx,
        pool: deps.pool,
        sessionStore: deps.sessionStore,
        observedAgySessions: new Set(deps.listAgySessionIds?.() ?? []),
    }, sessionId));
    const record = isAgy ? deps.sessionStore?.get(sessionId) : undefined;
    const link = deps.pool?.currentLink();
    const acpSessionId = isAgy && record?.acpSessionId && link
        && (record.linkIdentity === undefined || record.linkIdentity === link.identity)
        ? record.acpSessionId
        : null;
    const commands = isAgy ? getLatestAcpCommands(acpSessionId ?? undefined) : [];
    return {
        sessionId,
        acpSessionId,
        commands,
        skills: filterAgySkillCommands(commands),
        commandsRevision: getAcpCommandsRevision(),
        mode: acpSessionId
            ? getAcpSessionMode(acpSessionId)
            : sessionId && deps.getDesiredModeForSession
                ? deps.getDesiredModeForSession(sessionId)
                : (deps.config.acpPermissionMode?.get?.() ?? 'default'),
        availableModes: getAcpSessionAvailableModes(acpSessionId ?? undefined),
    };
}
//# sourceMappingURL=helpers.js.map
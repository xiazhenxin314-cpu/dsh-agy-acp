import { isBridgedModelId } from '../../shared/constants.js';
import { buildAcpPromptForTurn } from '../adapter/compaction-guard.js';
import { getSessionDesiredAcpMode } from '../commands/acp-command-bridge.js';
import { getOptionalService } from '../service-lookup.js';
/**
 * The directory an ACP turn must be opened in.
 *
 * Live value first: `workingDirectory.get(session)` is the committed directory
 * after every Host move, while the Session header only records the directory the
 * Session was created with. The header `cwd` is therefore the single fallback —
 * a Session with no recorded directory cannot be opened over ACP, which requires
 * an absolute `cwd`, so that case throws instead of guessing.
 * @param ctx - host or agent context; the service is optional in minimal profiles.
 * @param agent - agent whose Session is about to run an ACP turn.
 * @returns the directory to pass to `session/new` and `session/load`.
 */
export function resolveLiveCwd(ctx, agent) {
    const service = getOptionalService(ctx, 'workingDirectory')
        ?? getOptionalService(agent.ctx, 'workingDirectory');
    if (service && typeof service.get === 'function') {
        try {
            const live = service.get(agent.session);
            if (typeof live === 'string' && live.trim().length > 0)
                return live;
        }
        catch {
            // An unreadable projection falls through to the recorded header directory.
        }
    }
    const header = agent.session.header;
    const recorded = typeof header?.cwd === 'string' ? header.cwd.trim() : '';
    if (recorded.length > 0)
        return recorded;
    throw new Error('dsh-agy-acp: the session has no recorded working directory; an ACP session cannot be opened.');
}
function extractContextMessageBlocks(messages) {
    if (!messages || messages.length === 0)
        return [];
    const out = [];
    for (const msg of messages) {
        for (const block of msg.content) {
            if (block.type === 'text' && block.text.length > 0) {
                out.push({ type: 'text', text: block.text });
            }
        }
    }
    return out;
}
export function buildDriverPromptBlocks(agent, prepared, isFreshAcpSession, prevSyncedCount, forwardWorkspaceInstructions) {
    const sessionLike = agent.session;
    const contextBlocks = extractContextMessageBlocks(prepared.contextMessages);
    if (typeof sessionLike.deriveMessages === 'function') {
        const derived = sessionLike.deriveMessages();
        const { blocks, nextSyncedCount } = buildAcpPromptForTurn(derived, prevSyncedCount, isFreshAcpSession, {
            forwardWorkspaceInstructions,
        });
        if (prepared.latestAcpBlocks.length > 0) {
            const currentTurnMessages = 1 + (prepared.contextMessages?.length ?? 0);
            const priorDerived = derived.slice(0, Math.max(0, derived.length - currentTurnMessages));
            let syncPrefix = [];
            if (isFreshAcpSession && priorDerived.length > 0) {
                const probe = buildAcpPromptForTurn([...priorDerived, { role: 'user', content: [{ type: 'text', text: '__current__' }] }], 0, true, { forwardWorkspaceInstructions });
                if (probe.blocks[0]?.type === 'text' && probe.blocks[0].text.startsWith('<session_context_sync>')) {
                    syncPrefix = [probe.blocks[0]];
                }
            }
            return { blocks: [...syncPrefix, ...prepared.latestAcpBlocks, ...contextBlocks], nextSyncedCount };
        }
        return { blocks, nextSyncedCount };
    }
    // CE-6: never fabricate a user prompt; an empty result is rejected before `link.prompt`.
    return {
        blocks: [...prepared.latestAcpBlocks, ...contextBlocks],
        nextSyncedCount: prevSyncedCount + 1 + (prepared.contextMessages?.length ?? 0),
    };
}
export function resolveTargetModelAndEffort(runtime, defaultsTracker) {
    const agyDefault = defaultsTracker?.getAgyDefault();
    const modelId = runtime.model ?? agyDefault?.model;
    const reasoningEffort = runtime.model ? runtime.reasoningEffort : agyDefault?.reasoningEffort;
    return { ...(modelId ? { modelId } : {}), ...(reasoningEffort ? { reasoningEffort } : {}) };
}
export async function syncAcpSessionOptions(ctx, link, acpSessionId, dshSessionId, agent, config, target, signal, applied) {
    let appliedModelId = applied?.modelId;
    let appliedReasoningEffort = applied?.reasoningEffort;
    if (typeof link.setConfigOption === 'function') {
        const modelOptionId = link.catalog?.modelOptionId;
        if (target.modelId && modelOptionId && !isBridgedModelId(target.modelId)) {
            if (appliedModelId !== target.modelId) {
                try {
                    await link.setConfigOption(acpSessionId, modelOptionId, target.modelId, signal);
                    appliedModelId = target.modelId;
                    // A confirmed effort belongs to the model it was confirmed under: the agent may
                    // reset or clamp the thought level with the model, so the same level must be
                    // re-asserted instead of trusting the previous model's confirmation.
                    appliedReasoningEffort = undefined;
                }
                catch (err) {
                    if (signal?.aborted || link.closed)
                        throw err;
                    appliedModelId = undefined;
                    ctx.logger?.warn?.(`dsh-agy-acp: setConfigOption(model=${target.modelId}) failed:`, err);
                }
            }
        }
        else if (target.modelId && isBridgedModelId(target.modelId)) {
            // A bridged logical model owns its own link (and therefore its own ACP session), so a
            // switch normally never reaches this live-reuse path; invalidate defensively anyway so a
            // link that ever carries a changed logical model cannot keep a stale effort confirmation.
            if (appliedModelId !== target.modelId)
                appliedReasoningEffort = undefined;
            appliedModelId = target.modelId;
        }
        const thoughtOptionId = link.catalog?.thoughtOptionId;
        if (target.reasoningEffort && thoughtOptionId) {
            if (appliedReasoningEffort !== target.reasoningEffort) {
                try {
                    await link.setConfigOption(acpSessionId, thoughtOptionId, target.reasoningEffort, signal);
                    appliedReasoningEffort = target.reasoningEffort;
                }
                catch (err) {
                    if (signal?.aborted || link.closed)
                        throw err;
                    appliedReasoningEffort = undefined;
                    ctx.logger?.warn?.(`dsh-agy-acp: setConfigOption(thought_level=${target.reasoningEffort}) failed:`, err);
                }
            }
        }
    }
    if (typeof link.setSessionMode === 'function') {
        const desiredMode = getSessionDesiredAcpMode(dshSessionId, agent, config);
        const currentMode = typeof link.getSessionMode === 'function' ? link.getSessionMode(acpSessionId) : undefined;
        if (currentMode === undefined || desiredMode !== currentMode) {
            try {
                await link.setSessionMode(acpSessionId, desiredMode, signal);
            }
            catch (err) {
                if (signal?.aborted || link.closed)
                    throw err;
                ctx.logger?.warn?.(`dsh-agy-acp: setSessionMode(${desiredMode}) failed:`, err);
            }
        }
    }
    return {
        ...(appliedModelId ? { modelId: appliedModelId } : {}),
        ...(appliedReasoningEffort ? { reasoningEffort: appliedReasoningEffort } : {}),
    };
}
// Native pool links use randomUUID() without the bridge's isolated-HOME prefix.
const nativeLinkIdentity = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export async function openOrReuseAcpSession(opts) {
    const saved = opts.saved;
    const live = opts.liveSession;
    if (saved !== undefined
        && live !== undefined
        && !opts.link.closed
        && live.acpSessionId === saved.acpSessionId
        && live.linkIdentity === opts.link.identity
        && saved.linkIdentity === opts.link.identity
        && live.cwd === opts.cwd
        && saved.cwd === opts.cwd
        && live.replaceGen === opts.currentReplaceGen
        && saved.lastSurfaceReplaceGeneration === opts.currentReplaceGen) {
        return { acpSessionId: saved.acpSessionId, isFreshAcpSession: false, reusedLive: true };
    }
    const reusable = saved !== undefined
        && typeof saved.linkIdentity === 'string'
        && (saved.linkIdentity === opts.link.identity
            || (opts.allowNativeDiskLoad === true
                && nativeLinkIdentity.test(saved.linkIdentity)
                && nativeLinkIdentity.test(opts.link.identity)))
        && opts.link.supportsLoadSession === true
        && typeof opts.link.loadSession === 'function'
        && saved.cwd === opts.cwd
        && saved.lastSurfaceReplaceGeneration === opts.currentReplaceGen;
    if (saved !== undefined && reusable) {
        const { mcpServers, tenantKey } = await opts.prepareMcp();
        try {
            await opts.link.loadSession(saved.acpSessionId, opts.cwd, {
                ...(mcpServers ? { mcpServers } : {}),
                ...(opts.systemPromptAppend ? { systemPromptAppend: opts.systemPromptAppend } : {}),
                signal: opts.signal,
            });
            opts.commitTenant(tenantKey);
            return { acpSessionId: saved.acpSessionId, isFreshAcpSession: false };
        }
        catch (err) {
            // The agent no longer holds the session (or refused to reload it): fall through
            // to a fresh session instead of prompting an id this process cannot address.
            opts.mcpBridge.releaseTenant(tenantKey);
            if (opts.signal.aborted || opts.link.closed)
                throw err;
            opts.ctx?.logger?.warn?.(`dsh-agy-acp: session/load(${saved.acpSessionId}) failed; starting a new ACP session:`, err);
        }
    }
    const { mcpServers, tenantKey } = await opts.prepareMcp();
    try {
        const created = await opts.link.newSession(opts.cwd, {
            ...(mcpServers ? { mcpServers } : {}),
            ...(opts.systemPromptAppend ? { systemPromptAppend: opts.systemPromptAppend } : {}),
            signal: opts.signal,
        });
        opts.commitTenant(tenantKey);
        await releaseSupersededAcpSession(opts, created.sessionId);
        return { acpSessionId: created.sessionId, isFreshAcpSession: true };
    }
    catch (err) {
        opts.mcpBridge.releaseTenant(tenantKey);
        throw err;
    }
}
/**
 * Release the replaced ACP session of THIS link when the agent advertises
 * `session/close`, so a compaction rebuild does not strand the old one.
 * Sessions of another process (a different link identity) are not ours to close, and a refused
 * close is a warning: the turn already has its fresh session.
 * @param opts - the open options that selected the fresh session.
 * @param replacementId - the session id now in use.
 */
async function releaseSupersededAcpSession(opts, replacementId) {
    const saved = opts.saved;
    if (!saved || saved.acpSessionId === replacementId)
        return;
    if (saved.linkIdentity === undefined || saved.linkIdentity !== opts.link.identity)
        return;
    if (typeof opts.link.closeSession !== 'function' || opts.link.supportsCloseSession !== true)
        return;
    try {
        await opts.link.closeSession(saved.acpSessionId);
    }
    catch (err) {
        opts.ctx?.logger?.warn?.(`dsh-agy-acp: session/close(${saved.acpSessionId}) failed:`, err);
    }
}
/**
 * The watermark a turn that did not settle may leave behind.
 *
 * A fresh ACP session received none of this turn's context, so its next turn
 * must resend everything (0); a reused session still holds exactly what its
 * last settled turn committed, so its watermark is unchanged.
 * @param saved - the record read before the turn opened its session.
 * @param isFreshAcpSession - whether this turn created the ACP session.
 * @returns the count to persist.
 */
export function unsettledWatermark(saved, isFreshAcpSession) {
    return isFreshAcpSession ? 0 : (saved?.syncedMessageCount ?? 0);
}
/**
 * Commit the number of messages this ACP session has actually received.
 *
 * Prompt building only *reports* `nextSyncedCount`; persisting it before the
 * prompt settles would tell the next turn those messages are already in AGY
 * history when they never arrived, so the caller must call this after
 * settlement (accepted prompt, no retry pending).
 * The write runs inside the session's store lane, so a concurrent mapping-cache
 * update cannot drop this watermark between its own read and write.
 * @param sessionStore - store holding the DSH -> ACP mapping.
 * @param sessionId - DSH session id (mapping key).
 * @param previous - record read before the turn; its model/effort/link facts are kept when the commit omits them.
 * @param nextSyncedCount - messages the ACP session now holds (from prompt building).
 * @param commit - the ACP session identity and selection this turn used.
 * @returns the record written, so a caller can keep its in-memory copy in step.
 * @throws RangeError when the watermark is not a non-negative integer.
 */
export async function commitSyncWatermark(sessionStore, sessionId, previous, nextSyncedCount, commit) {
    if (!Number.isInteger(nextSyncedCount) || nextSyncedCount < 0) {
        throw new RangeError(`dsh-agy-acp: invalid ACP sync watermark ${String(nextSyncedCount)} for session ${sessionId}`);
    }
    const model = commit.modelId ?? previous?.currentModel;
    const modelChanged = commit.modelId !== undefined && commit.modelId !== previous?.currentModel;
    const hasExplicitEffort = Object.prototype.hasOwnProperty.call(commit, 'reasoningEffort');
    const effort = hasExplicitEffort || modelChanged ? commit.reasoningEffort : previous?.currentEffort;
    const linkIdentity = commit.linkIdentity ?? previous?.linkIdentity;
    const record = {
        acpSessionId: commit.acpSessionId,
        cwd: commit.cwd,
        syncedMessageCount: nextSyncedCount,
        lastSurfaceReplaceGeneration: commit.lastSurfaceReplaceGeneration,
        ...(model ? { currentModel: model } : {}),
        ...(effort ? { currentEffort: effort } : {}),
        ...(linkIdentity !== undefined ? { linkIdentity } : {}),
    };
    await sessionStore.serialize(sessionId, () => sessionStore.set(sessionId, record));
    return record;
}
/**
 * Resolve one `brainReader` dependency to the reader valid right now: a getter is
 * invoked (once per turn by the driver), an attached reader passes through as-is,
 * and absent stays absent.
 */
export function resolveBrainReader(dep) {
    return typeof dep === 'function' ? dep() : dep;
}
//# sourceMappingURL=driver-helpers.js.map
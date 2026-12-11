/**
 * Host-side automatic AGY command/skill discovery with async skill-root
 * fingerprinting, per-cwd revision tracking, and cooldown-guarded re-probing.
 *
 * @module host/commands/agy-command-discovery
 */
import { readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { getAcpCommandsRevision, getAcpSessionAvailableModes, getAcpSessionMode, hasObservedAcpCommands, } from '../acp/agent-link.js';
import { getOptionalService } from '../service-lookup.js';
import { filterAgySkillCommands } from './command-helpers.js';
import { isAgySessionId } from './skill-catalog.js';
const DEFAULT_REFRESH_COOLDOWN_MS = 5_000;
const MAX_TRACKED_CWDS = 64;
function raceWithAbort(promise, signal) {
    if (!signal)
        return promise;
    if (signal.aborted)
        return Promise.resolve(undefined);
    return new Promise((resolve, reject) => {
        const onAbort = () => resolve(undefined);
        signal.addEventListener('abort', onAbort, { once: true });
        promise.then((value) => {
            signal.removeEventListener('abort', onAbort);
            resolve(signal.aborted ? undefined : value);
        }, (err) => {
            signal.removeEventListener('abort', onAbort);
            if (signal.aborted)
                resolve(undefined);
            else
                reject(err);
        });
    });
}
async function statMtime(path) {
    try {
        const info = await stat(path);
        return `${Math.trunc(info.mtimeMs)}`;
    }
    catch {
        return 'missing';
    }
}
async function fingerprintSkillDir(root, includePluginSubdirs) {
    const rootMtime = await statMtime(root);
    if (rootMtime === 'missing')
        return { fp: `${root}:missing`, present: false };
    let names = [];
    try {
        const entries = await readdir(root, { withFileTypes: true });
        names = entries
            .filter((entry) => entry.isDirectory() || entry.isSymbolicLink() || entry.name.endsWith('.md'))
            .map((entry) => entry.name)
            .sort();
    }
    catch {
        return { fp: `${root}:${rootMtime}:unreadable`, present: true };
    }
    const childParts = await Promise.all(names.map(async (name) => {
        const child = join(root, name);
        const childMtime = await statMtime(child);
        if (!includePluginSubdirs) {
            const skillMtime = await statMtime(join(child, 'SKILL.md'));
            return `${name}=${childMtime}:${skillMtime}`;
        }
        const skillsDir = join(child, 'skills');
        const skillsDirMtime = await statMtime(skillsDir);
        if (skillsDirMtime === 'missing')
            return `${name}=${childMtime}`;
        let nested = [];
        try {
            nested = (await readdir(skillsDir)).sort();
        }
        catch {
            return `${name}=${childMtime}:${skillsDirMtime}`;
        }
        const nestedParts = await Promise.all(nested.map(async (sub) => {
            const subDir = join(skillsDir, sub);
            return `${sub}=${await statMtime(subDir)}:${await statMtime(join(subDir, 'SKILL.md'))}`;
        }));
        return `${name}=${childMtime}:${skillsDirMtime}[${nestedParts.join(',')}]`;
    }));
    return { fp: `${root}:${rootMtime}(${childParts.join(';')})`, present: true };
}
export async function computeDefaultSkillRootsFingerprint(home, cwd) {
    const globalRoots = [
        [join(home, '.gemini', 'config', 'skills'), false],
        [join(home, '.gemini', 'config', 'plugins'), true],
        [join(home, '.agents', 'skills'), false],
    ];
    const workspaceRoots = cwd
        ? [
            [join(cwd, '.agents', 'skills'), false],
            [join(cwd, '.gemini', 'skills'), false],
        ]
        : [];
    const [globalRes, wsRes] = await Promise.all([
        Promise.all(globalRoots.map(([dir, isPlugin]) => fingerprintSkillDir(dir, isPlugin))),
        Promise.all(workspaceRoots.map(([dir, isPlugin]) => fingerprintSkillDir(dir, isPlugin))),
    ]);
    return {
        globalFp: globalRes.map((r) => r.fp).join('|'),
        workspaceFp: wsRes.map((r) => r.fp).join('|'),
        hasWorkspaceSkills: wsRes.some((r) => r.present),
    };
}
function resolveSessionCwd(deps, sessionId) {
    const agentsSvc = getOptionalService(deps.ctx, 'agents');
    const agent = sessionId ? agentsSvc?.get?.(sessionId) : undefined;
    const workingDirSvc = getOptionalService(deps.ctx, 'workingDirectory');
    if (agent && workingDirSvc && typeof workingDirSvc.get === 'function') {
        try {
            const live = workingDirSvc.get(agent.session)?.trim();
            if (live)
                return live;
        }
        catch {
            // Fall through to header/store cwd.
        }
    }
    const headerCwd = agent?.session?.header?.cwd;
    if (typeof headerCwd === 'string' && headerCwd.trim())
        return headerCwd.trim();
    const recordCwd = sessionId ? deps.sessionStore.get(sessionId)?.cwd?.trim() : undefined;
    if (recordCwd)
        return recordCwd;
    return process.cwd();
}
export function createAgyCommandDiscovery(deps) {
    const cooldownMs = deps.cooldownMs ?? DEFAULT_REFRESH_COOLDOWN_MS;
    const now = deps.now ?? Date.now;
    const home = deps.homeDir ?? homedir();
    const computeFp = deps.computeFingerprint ?? ((cwd) => computeDefaultSkillRootsFingerprint(home, cwd));
    let lastInitialAttemptAt = 0;
    const cwdStates = new Map();
    const inFlightByCwd = new Map();
    const setCwdState = (cwd, state) => {
        if (!cwdStates.has(cwd) && cwdStates.size >= MAX_TRACKED_CWDS) {
            const oldest = cwdStates.keys().next().value;
            if (oldest !== undefined)
                cwdStates.delete(oldest);
        }
        cwdStates.set(cwd, state);
    };
    const runRefresh = async (cwd, fp, preferInitialDiscovery, signal) => {
        if (signal?.aborted)
            return;
        const existing = inFlightByCwd.get(cwd);
        if (existing) {
            await raceWithAbort(existing, signal);
            return;
        }
        const task = (async () => {
            const attemptAt = now();
            lastInitialAttemptAt = attemptAt;
            const prev = cwdStates.get(cwd);
            setCwdState(cwd, {
                globalFp: prev?.globalFp ?? fp.globalFp,
                workspaceFp: prev?.workspaceFp ?? fp.workspaceFp,
                lastAttemptAt: attemptAt,
                refreshedRevision: prev?.refreshedRevision ?? 0,
                ...(prev?.commands ? { commands: prev.commands } : {}),
            });
            try {
                const info = await deps.pool.probeBinary();
                if (!info.installed)
                    return;
                if (preferInitialDiscovery) {
                    await deps.pool.discoverModels(cwd);
                    if (hasObservedAcpCommands() || deps.pool.currentLink()?.hasCachedAvailableCommands()) {
                        const cmds = deps.pool.currentLink()?.getCachedAvailableCommands();
                        setCwdState(cwd, {
                            globalFp: fp.globalFp,
                            workspaceFp: fp.workspaceFp,
                            lastAttemptAt: attemptAt,
                            refreshedRevision: getAcpCommandsRevision(),
                            ...(cmds ? { commands: cmds } : {}),
                        });
                        return;
                    }
                }
                const commands = await deps.pool.refreshCommands(cwd);
                setCwdState(cwd, {
                    globalFp: fp.globalFp,
                    workspaceFp: fp.workspaceFp,
                    lastAttemptAt: attemptAt,
                    refreshedRevision: getAcpCommandsRevision(),
                    commands,
                });
            }
            catch {
                // Keep last good commands on transient probe error; cooldown prevents hammering.
            }
        })().finally(() => {
            if (inFlightByCwd.get(cwd) === task)
                inFlightByCwd.delete(cwd);
        });
        inFlightByCwd.set(cwd, task);
        await raceWithAbort(task, signal);
    };
    const captureBaseline = async (cwd = process.cwd()) => {
        try {
            const fp = await computeFp(cwd);
            const ts = now();
            lastInitialAttemptAt = ts;
            if (!cwdStates.has(cwd)) {
                const link = deps.pool.currentLink();
                const cached = link?.hasCachedAvailableCommands() ? link.getCachedAvailableCommands() : undefined;
                setCwdState(cwd, {
                    globalFp: fp.globalFp,
                    workspaceFp: fp.workspaceFp,
                    lastAttemptAt: ts,
                    refreshedRevision: cached ? getAcpCommandsRevision() : 0,
                    ...(cached ? { commands: cached } : {}),
                });
            }
        }
        catch {
            // Best-effort baseline capture.
        }
    };
    const getCommandsSnapshot = async (sessionId, signal) => {
        const record = sessionId ? deps.sessionStore.get(sessionId) : undefined;
        const link = deps.pool.currentLink();
        const ownedAcpSessionId = record?.acpSessionId && link
            && (record.linkIdentity === undefined || record.linkIdentity === link.identity)
            ? record.acpSessionId
            : null;
        const mode = ownedAcpSessionId
            ? getAcpSessionMode(ownedAcpSessionId)
            : sessionId && deps.getDesiredModeForSession
                ? deps.getDesiredModeForSession(sessionId)
                : (deps.config.acpPermissionMode?.get?.() ?? 'default');
        const availableModes = getAcpSessionAvailableModes(ownedAcpSessionId ?? undefined);
        if (!sessionId || !isAgySessionId({
            ctx: deps.ctx,
            pool: deps.pool,
            sessionStore: deps.sessionStore,
            observedAgySessions: deps.observedAgySessions,
        }, sessionId)) {
            return {
                sessionId,
                acpSessionId: null,
                commands: [],
                skills: [],
                commandsRevision: getAcpCommandsRevision(),
                mode,
                availableModes,
            };
        }
        const cwd = resolveSessionCwd(deps, sessionId);
        const fp = await computeFp(cwd);
        if (signal?.aborted) {
            return {
                sessionId,
                acpSessionId: ownedAcpSessionId,
                commands: [],
                skills: [],
                commandsRevision: getAcpCommandsRevision(),
                mode,
                availableModes,
            };
        }
        let state = cwdStates.get(cwd);
        const currentNow = now();
        const noCommandsYet = !hasObservedAcpCommands() && !(link?.hasCachedAvailableCommands());
        if (noCommandsYet) {
            if (currentNow - lastInitialAttemptAt >= cooldownMs || state === undefined) {
                await runRefresh(cwd, fp, true, signal);
            }
        }
        else if (state === undefined) {
            if (ownedAcpSessionId && link?.hasSessionCommands(ownedAcpSessionId)) {
                state = {
                    globalFp: fp.globalFp,
                    workspaceFp: fp.workspaceFp,
                    lastAttemptAt: 0,
                    refreshedRevision: link.getSessionCommandsRevision(ownedAcpSessionId),
                    commands: link.getSessionCommands(ownedAcpSessionId),
                };
                setCwdState(cwd, state);
            }
            else {
                await runRefresh(cwd, fp, false, signal);
            }
        }
        else {
            const fpChanged = state.globalFp !== fp.globalFp
                || state.workspaceFp !== fp.workspaceFp
                || state.commands === undefined;
            if (fpChanged && currentNow - state.lastAttemptAt >= cooldownMs) {
                await runRefresh(cwd, fp, false, signal);
            }
        }
        const activeLink = deps.pool.currentLink();
        const updatedState = cwdStates.get(cwd);
        let commands;
        if (ownedAcpSessionId && activeLink?.hasSessionCommands(ownedAcpSessionId)) {
            const sessionRev = activeLink.getSessionCommandsRevision(ownedAcpSessionId);
            if (updatedState?.commands && updatedState.refreshedRevision > sessionRev) {
                commands = updatedState.commands;
            }
            else {
                commands = activeLink.getSessionCommands(ownedAcpSessionId);
            }
        }
        else if (updatedState?.commands) {
            commands = updatedState.commands;
        }
        else {
            commands = [];
        }
        return {
            sessionId,
            acpSessionId: ownedAcpSessionId,
            commands,
            skills: filterAgySkillCommands(commands),
            commandsRevision: getAcpCommandsRevision(),
            mode,
            availableModes,
        };
    };
    return { captureBaseline, getCommandsSnapshot };
}
//# sourceMappingURL=agy-command-discovery.js.map
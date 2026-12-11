/** Security-hardened Antigravity brain directory reader (`~/.gemini/antigravity/brain/`). */
import { basename, extname, isAbsolute, relative, resolve as resolvePath, sep } from 'node:path';
import { MAX_ARTIFACT_BYTES, MAX_CONV_ARTIFACTS, MAX_TRANSCRIPT_ENTRIES, MAX_TRANSCRIPT_TAIL_BYTES, MIME_BY_EXT, REJECTED_ARTIFACT_EXTENSIONS, chargeSnapshotScan, createSnapshotReadBudget, defaultBrainRoots, extractConvIdFromTextOrRecord, isValidConvId, oneLine, parseJsonLines, readConversationJson, readConversationTail, scanConvDirArtifacts, toArtifactUrl, } from './brain-parsers.js';
import { openBrainConversation, readConversationBytes } from './brain-path.js';
import { readSwarmSnapshot } from './brain-snapshot.js';
import { computeSwarmFingerprint } from './swarm-fingerprint.js';
import { WorkbenchSnapshotCache } from './workbench-cache.js';
export { isValidConvId };
export class AgyBrainReader {
    sessionStore;
    roots;
    liveSubagents = new Map();
    cache = new WorkbenchSnapshotCache();
    invalidateCache(dshSessionId) {
        this.cache.invalidate(dshSessionId);
    }
    computeSwarmFingerprint(dir, acpSessionId, dshSessionId, versionTag) {
        return computeSwarmFingerprint({
            dir,
            acpSessionId,
            versionTag,
            rosterMemo: this.cache.getRosterMemo(dshSessionId),
            liveSubagents: [...(this.liveSubagents.get(dshSessionId)?.values() ?? [])],
            openConversation: (convId) => this.conversationContext(convId),
            readRosterIds: async (coordinator) => [...(await this.rosterConversationIds(coordinator))],
        });
    }
    onSubagentUpdate;
    setSubagentUpdateListener(fn) {
        this.onSubagentUpdate = fn;
    }
    constructor(sessionStore, brainRoots) {
        this.sessionStore = sessionStore;
        this.roots = brainRoots && brainRoots.length > 0 ? brainRoots : defaultBrainRoots();
    }
    /**
     * Route authorization seam: a DSH session owns the conversation mapped by its
     * injected AcpSessionStore record, conversations produced by that session's own
     * live tool updates, or members of its coordinator's canonical swarm roster.
     * Disk observation alone never grants ownership.
     */
    async ownsConversation(sessionId, convId) {
        const dshSessionId = sessionId.trim();
        const targetConvId = convId.trim();
        if (!dshSessionId || !targetConvId || !isValidConvId(targetConvId))
            return false;
        const rootConvId = this.sessionRootConversationId(dshSessionId);
        if (!rootConvId || !isValidConvId(rootConvId))
            return false;
        if (rootConvId === targetConvId)
            return true;
        if (this.childConversationIds(dshSessionId).has(targetConvId))
            return true;
        const coordinator = await this.conversationContext(rootConvId);
        return coordinator ? (await this.rosterConversationIds(coordinator)).has(targetConvId) : false;
    }
    childConversationIds(dshSessionId) {
        const out = new Set();
        for (const item of this.liveSubagents.get(dshSessionId)?.values() ?? []) {
            if (item.conversationId && isValidConvId(item.conversationId))
                out.add(item.conversationId);
        }
        return out;
    }
    async rosterConversationIds(coordinator) {
        const out = new Set();
        const roster = await readConversationJson(coordinator, '.system_generated/swarm/members.json');
        if (!roster || typeof roster !== 'object' || Array.isArray(roster))
            return out;
        const members = roster.members;
        if (!members || typeof members !== 'object' || Array.isArray(members))
            return out;
        for (const value of Object.values(members)) {
            if (!value || typeof value !== 'object')
                continue;
            const id = value.conversation_id;
            if (typeof id === 'string' && isValidConvId(id))
                out.add(id);
        }
        return out;
    }
    clearSession(dshSessionId) {
        this.liveSubagents.delete(dshSessionId);
        this.cache.clearSession(dshSessionId);
    }
    recordToolUpdate(input) {
        const toolName = (input.state.name ?? input.meta.toolName ?? '').trim();
        if (toolName !== 'invoke_subagent')
            return;
        const rawIn = (input.state.rawInput && typeof input.state.rawInput === 'object'
            ? input.state.rawInput
            : {});
        const agentName = String(rawIn.TypeName
            ?? rawIn.Role
            ?? rawIn.SubagentType
            ?? rawIn.subagent_type
            ?? rawIn.agentName
            ?? rawIn.agent
            ?? rawIn.name
            ?? rawIn.type
            ?? 'subagent').trim() || 'subagent';
        const roleLabel = typeof rawIn.Role === 'string' && rawIn.Role.trim()
            ? rawIn.Role.trim()
            : undefined;
        const rawTask = rawIn.Prompt ?? rawIn.Task ?? rawIn.task ?? rawIn.prompt ?? rawIn.description;
        const title = typeof rawTask === 'string' && rawTask.trim()
            ? oneLine(rawTask, 120)
            : input.state.title;
        const conversationId = extractConvIdFromTextOrRecord(input.state.rawOutput)
            ?? extractConvIdFromTextOrRecord(input.meta.outputText)
            ?? null;
        const artifacts = this.buildArtifactRefs(input.meta);
        let sessionMap = this.liveSubagents.get(input.dshSessionId);
        if (!sessionMap) {
            sessionMap = new Map();
            this.liveSubagents.set(input.dshSessionId, sessionMap);
        }
        const prev = sessionMap.get(input.state.acpToolCallId);
        const now = Date.now();
        const isTerminal = input.state.status === 'completed' || input.state.status === 'failed';
        const fallbackActivity = prev?.lastActivity ?? (roleLabel && roleLabel !== agentName ? roleLabel : undefined);
        const item = {
            id: input.state.acpToolCallId,
            kind: 'subagent',
            agentName,
            title,
            status: input.state.status,
            conversationId: conversationId ?? prev?.conversationId ?? null,
            startedAt: prev?.startedAt ?? now,
            completedAt: isTerminal ? (prev?.completedAt ?? now) : null,
            ...(input.meta.outputText
                ? { lastActivity: oneLine(input.meta.outputText, 120) }
                : fallbackActivity
                    ? { lastActivity: fallbackActivity }
                    : {}),
            ...(input.state.status === 'failed' && input.meta.outputText
                ? { error: oneLine(input.meta.outputText, 200) }
                : {}),
            ...(artifacts.length > 0 ? { artifacts } : prev?.artifacts ? { artifacts: prev.artifacts } : {}),
        };
        sessionMap.set(input.state.acpToolCallId, item);
        this.cache.invalidate(input.dshSessionId);
        this.onSubagentUpdate?.({
            parentSessionId: input.dshSessionId,
            item,
            ...(typeof rawTask === 'string' && rawTask.trim() ? { promptText: rawTask.trim() } : {}),
        });
    }
    buildArtifactRefs(meta) {
        const out = [];
        const seen = new Set();
        let idx = 0;
        for (const img of meta.images ?? []) {
            const resolved = img.savedPath ? this.resolveBrainArtifactFromAbsPath(img.savedPath) : null;
            const uri = resolved
                ? toArtifactUrl(resolved.convId, resolved.relPath)
                : img.uri;
            const key = uri ?? img.savedPath ?? `img-${idx}`;
            if (seen.has(key))
                continue;
            seen.add(key);
            out.push({
                id: `art-${++idx}`,
                name: img.name ?? (img.savedPath ? basename(img.savedPath) : `image-${idx}`),
                mimeType: img.mimeType,
                ...(resolved ? { path: resolved.relPath } : img.savedPath ? { path: img.savedPath } : {}),
                ...(uri ? { uri } : {}),
            });
        }
        for (const res of meta.resources ?? []) {
            const key = res.uri;
            if (!key || seen.has(key))
                continue;
            seen.add(key);
            out.push({
                id: `res-${++idx}`,
                name: res.title ?? res.name ?? basename(res.uri),
                mimeType: res.mimeType ?? 'application/octet-stream',
                uri: res.uri,
            });
        }
        return out;
    }
    resolveBrainArtifactFromAbsPath(absPath) {
        if (!absPath || !isAbsolute(absPath))
            return null;
        for (const root of this.roots) {
            const resolvedRoot = resolvePath(root);
            const resolvedTarget = resolvePath(absPath);
            const rootPrefix = resolvedRoot.endsWith(sep) ? resolvedRoot : resolvedRoot + sep;
            if (!resolvedTarget.startsWith(rootPrefix))
                continue;
            const rel = relative(resolvedRoot, resolvedTarget);
            const parts = rel.split(sep).filter(Boolean);
            if (parts.length < 2)
                continue;
            if (parts[0] === 'v1' && parts.length >= 5) {
                const convId = parts.slice(0, 4).join('/');
                const relPath = parts.slice(4).join('/');
                if (isValidConvId(convId) && relPath)
                    return { convId, relPath };
            }
            else if (isValidConvId(parts[0])) {
                const convId = parts[0];
                const relPath = parts.slice(1).join('/');
                if (relPath)
                    return { convId, relPath };
            }
        }
        return null;
    }
    /**
     * Canonical, link-free conversation context. Every parser (members, plan, board,
     * transcript, artifacts) for one conversation open shares the value returned here.
     */
    conversationContext(convId) {
        if (!isValidConvId(convId))
            return Promise.resolve(null);
        return openBrainConversation(this.roots, convId);
    }
    sessionRootConversationId(dshSessionId) {
        const acpSessionId = this.sessionStore?.get(dshSessionId)?.acpSessionId?.trim();
        return acpSessionId ? acpSessionId : null;
    }
    scanConversationArtifacts(ctx) {
        return scanConvDirArtifacts(ctx);
    }
    getWorkbenchSnapshot(dshSessionId) {
        return this.cache.runSingleFlight(dshSessionId, async (gen) => {
            const acpSessionId = this.sessionStore?.get(dshSessionId)?.acpSessionId ?? null;
            // One checked context per conversation open; every parser below reuses it.
            const coordinator = acpSessionId ? await this.conversationContext(acpSessionId) : null;
            const fingerprint = await this.computeSwarmFingerprint(coordinator?.dir ?? null, acpSessionId, dshSessionId, gen);
            const cached = this.cache.get(dshSessionId, fingerprint);
            if (cached)
                return { fingerprint, snapshot: cached };
            // One snapshot allowance with two byte pools: the plan and the board draw on the
            // board pool, while member transcripts and live-subagent scans draw on the member
            // pool. readSwarmSnapshot re-arms the wall clock when the member pass begins, so a
            // slow plan or board read never spends the members' 200 ms.
            const budget = createSnapshotReadBudget();
            const swarm = await readSwarmSnapshot(coordinator, budget, convId => this.conversationContext(convId));
            let degraded = swarm.degraded;
            const subagentList = [];
            for (const sub of this.liveSubagents.get(dshSessionId)?.values() ?? []) {
                // A snapshot inspects at most MAX_LIVE_SUBAGENT_SCANS live conversations and
                // charges each scan to the member pool and the member pass's clock.
                if (!sub.conversationId || (sub.artifacts && sub.artifacts.length > 0)) {
                    subagentList.push(sub);
                    continue;
                }
                if (!chargeSnapshotScan(budget)) {
                    degraded = true;
                    subagentList.push(sub);
                    continue;
                }
                const diskArtifacts = await this.scanConversationArtifacts(await this.conversationContext(sub.conversationId));
                subagentList.push(diskArtifacts.length > 0 ? { ...sub, artifacts: diskArtifacts } : sub);
            }
            const hasSwarm = swarm.members.length > 0 || swarm.board.length > 0 || swarm.plan !== null;
            const hasSubagents = subagentList.length > 0;
            const mode = hasSwarm && hasSubagents
                ? 'mixed'
                : hasSwarm
                    ? 'swarm'
                    : hasSubagents
                        ? 'subagents'
                        : 'idle';
            const snapshot = {
                sessionId: dshSessionId,
                acpSessionId,
                coordinatorConversationId: hasSwarm ? acpSessionId : null,
                mode,
                swarmTitle: swarm.swarmTitle,
                plan: swarm.plan,
                members: swarm.members,
                board: swarm.board,
                subagents: subagentList,
                updatedAt: Date.now(),
                ...(swarm.omittedMembers > 0 ? { omittedMembers: swarm.omittedMembers } : {}),
                ...(degraded ? { degraded: true } : {}),
            };
            return { fingerprint, snapshot };
        });
    }
    async getTranscript(convId, maxEntries = MAX_TRANSCRIPT_ENTRIES) {
        const ctx = await this.conversationContext(convId);
        if (!ctx)
            return [];
        const tail = await readConversationTail(ctx, '.system_generated/logs/transcript.jsonl', MAX_TRANSCRIPT_TAIL_BYTES);
        if (!tail)
            return [];
        const rows = parseJsonLines(tail.text);
        const entries = [];
        const diskArtifacts = (await this.scanConversationArtifacts(ctx)).slice(0, MAX_CONV_ARTIFACTS);
        let index = 0;
        for (const step of rows) {
            const rawType = typeof step.type === 'string' ? step.type : '';
            const ts = (typeof step.timestamp === 'string' || typeof step.timestamp === 'number')
                ? step.timestamp
                : (typeof step.time === 'string' || typeof step.time === 'number')
                    ? step.time
                    : null;
            if (rawType === 'USER_INPUT') {
                const text = typeof step.content === 'string'
                    ? step.content
                    : typeof step.text === 'string'
                        ? step.text
                        : typeof step.userInput === 'string'
                            ? step.userInput
                            : JSON.stringify(step.userInput ?? step.content ?? '');
                entries.push({
                    index: index++,
                    type: 'user',
                    timestamp: ts,
                    text,
                });
            }
            else if (rawType === 'PLANNER_RESPONSE') {
                const thinking = typeof step.thinking === 'string' && step.thinking.trim() ? step.thinking : null;
                const content = typeof step.content === 'string' && step.content.trim() ? step.content : null;
                if (thinking || content) {
                    entries.push({
                        index: index++,
                        type: 'planner',
                        timestamp: ts,
                        text: content,
                        thinking,
                    });
                }
                const calls = Array.isArray(step.tool_calls) ? step.tool_calls : [];
                for (const rawTc of calls) {
                    if (!rawTc || typeof rawTc !== 'object')
                        continue;
                    const tc = rawTc;
                    entries.push({
                        index: index++,
                        type: 'tool_call',
                        timestamp: ts,
                        toolName: typeof tc.name === 'string' ? tc.name : null,
                        toolCallId: typeof tc.id === 'string' ? tc.id : null,
                        status: typeof step.status === 'string' ? step.status : null,
                        args: tc.args,
                    });
                }
            }
            else if (rawType === 'GENERIC') {
                const resultText = typeof step.content === 'string'
                    ? step.content
                    : typeof step.output === 'string'
                        ? step.output
                        : null;
                entries.push({
                    index: index++,
                    type: 'tool_result',
                    timestamp: ts,
                    text: resultText,
                    status: typeof step.status === 'string' ? step.status : null,
                    toolCallId: typeof step.tool_call_id === 'string' ? step.tool_call_id : null,
                    result: step.result ?? step.output ?? step.content,
                });
            }
            else if (rawType === 'ERROR_MESSAGE') {
                entries.push({
                    index: index++,
                    type: 'error',
                    timestamp: ts,
                    text: typeof step.error === 'string' ? step.error : typeof step.message === 'string' ? step.message : 'Error',
                });
            }
            else {
                const text = typeof step.content === 'string' ? step.content : typeof step.message === 'string' ? step.message : null;
                entries.push({
                    index: index++,
                    type: 'system',
                    timestamp: ts,
                    text,
                });
            }
        }
        const sliced = entries.slice(-Math.max(1, maxEntries));
        if (diskArtifacts.length > 0 && sliced.length > 0) {
            const last = sliced[sliced.length - 1];
            sliced[sliced.length - 1] = {
                ...last,
                artifacts: diskArtifacts,
            };
        }
        return sliced;
    }
    async readArtifactFile(convId, relFile) {
        if (!isValidConvId(convId) || !relFile)
            return 'forbidden';
        if (isAbsolute(relFile) || relFile.includes('..') || relFile.includes('\0') || relFile.includes('\\') || relFile.includes('%'))
            return 'forbidden';
        const ctx = await this.conversationContext(convId);
        if (!ctx)
            return null;
        const ext = extname(relFile).toLowerCase();
        if (REJECTED_ARTIFACT_EXTENSIONS.has(ext))
            return 'forbidden';
        const mimeType = MIME_BY_EXT[ext];
        if (!mimeType)
            return 'forbidden';
        const read = await readConversationBytes(ctx, relFile, MAX_ARTIFACT_BYTES);
        if (read.kind === 'forbidden')
            return 'forbidden';
        if (read.kind === 'missing')
            return null;
        return { buffer: read.buffer, mimeType, filename: basename(relFile) };
    }
}
//# sourceMappingURL=brain-reader.js.map
/**
 * Swarm workbench cache fingerprint: extends the coordinator three-file mtime
 * identity with every member transcript, the roster stat key, and each live
 * subagent conversation directory, so any disk-level change invalidates the
 * cached snapshot without re-reading file contents.
 *
 * @module host/workbench/swarm-fingerprint
 */
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
export function createRosterMemo() {
    return { key: '', ids: [] };
}
const statStamp = (st) => `${st.ino}:${st.size}:${st.mtimeMs}`;
const dirStamp = (st) => `${st.ino}:${st.mtimeMs}`;
export async function computeSwarmFingerprint(input) {
    const { dir, acpSessionId, versionTag } = input;
    let fp = `${acpSessionId ?? ''}:${versionTag}`;
    if (dir && acpSessionId) {
        const swarmDir = join(dir, '.system_generated', 'swarm');
        let membersStat = '-';
        for (const rel of ['members.json', 'plan.json', 'board.jsonl']) {
            try {
                const stamp = statStamp(await stat(join(swarmDir, rel)));
                fp += `|${rel}:${stamp}`;
                if (rel === 'members.json')
                    membersStat = stamp;
            }
            catch {
                fp += `|${rel}:-`;
            }
        }
        // Roster cache key: reuse the parsed member conversation ids while the
        // members.json stat string is unchanged, so a poll never re-reads the roster.
        const rosterCtx = await input.openConversation(acpSessionId);
        if (!rosterCtx || membersStat === '-') {
            input.rosterMemo.key = '';
            input.rosterMemo.ids = [];
            fp += '|roster:-';
        }
        else {
            if (input.rosterMemo.key !== membersStat) {
                const ids = [...(await input.readRosterIds(rosterCtx))].sort();
                input.rosterMemo.ids = ids;
                input.rosterMemo.key = membersStat;
            }
            fp += `|roster:${membersStat}`;
            // Member transcripts: any append or rewrite of a member conversation's own
            // transcript changes the fingerprint even when the coordinator is silent.
            for (const convId of input.rosterMemo.ids) {
                const ctx = await input.openConversation(convId);
                if (!ctx?.dir) {
                    // Never stat a CWD-relative path when the conversation cannot be resolved.
                    fp += `|member:${convId}:-`;
                    continue;
                }
                try {
                    const st = await stat(join(ctx.dir, '.system_generated', 'logs', 'transcript.jsonl'));
                    fp += `|member:${convId}:${statStamp(st)}`;
                }
                catch {
                    fp += `|member:${convId}:-`;
                }
            }
        }
    }
    // Live subagent conversation directories: a directory mutation (new artifact,
    // new log) invalidates the snapshot for that DSH session even without members.json.
    const liveIds = input.liveSubagents
        .map(sub => sub.conversationId)
        .filter((id) => typeof id === 'string' && id.length > 0)
        .sort();
    for (const convId of liveIds) {
        const ctx = await input.openConversation(convId);
        if (!ctx || !ctx.dir) {
            fp += `|live:${convId}:-`;
            continue;
        }
        try {
            const st = await stat(ctx.dir);
            fp += `|live:${convId}:${dirStamp(st)}`;
        }
        catch {
            fp += `|live:${convId}:-`;
        }
    }
    return fp;
}
//# sourceMappingURL=swarm-fingerprint.js.map
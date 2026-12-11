import { MAX_BOARD_FILE_BYTES, MAX_BOARD_MESSAGES, MAX_JSON_FILE_BYTES, MAX_SNAPSHOT_MEMBERS, extractMentions, isValidConvId, parseJsonLines, parsePlanJson, readConversationJson, readConversationTail, startMemberClock, summarizeConversationTranscript, } from './brain-parsers.js';
const PLAN_PATH = '.system_generated/swarm/plan.json';
const BOARD_PATH = '.system_generated/swarm/board.jsonl';
const MEMBERS_PATH = '.system_generated/swarm/members.json';
/** Charge one plan or board tail to their shared allowance, never to the members'.
 * A truncated read spent its whole window: the torn first line was dropped first. */
function chargeTail(budget, tail, windowBytes) {
    budget.remainingBoardBytes -= tail.truncated ? windowBytes : Buffer.byteLength(tail.text, 'utf8');
}
/** 0 for the coordinator, 1 for everyone else: ranking puts the coordinator first. */
function roleRank(val) {
    if (!val || typeof val !== 'object')
        return 1;
    const role = val.role;
    return typeof role === 'string' && role.trim() === 'coordinator' ? 0 : 1;
}
/**
 * Read the plan and the board first. Each is bounded by its own file limit and
 * charged to the board pool, so the member pass keeps its whole budget; a read
 * the spent pool can no longer pay for is skipped and reported as degraded.
 */
async function readPlanAndBoard(coordinator, budget, board) {
    let plan = null;
    let degraded = false;
    const planWindow = Math.min(MAX_JSON_FILE_BYTES, budget.remainingBoardBytes);
    if (planWindow <= 0)
        degraded = true;
    const planTail = planWindow > 0 ? await readConversationTail(coordinator, PLAN_PATH, planWindow) : null;
    if (planTail) {
        chargeTail(budget, planTail, planWindow);
        if (planTail.truncated)
            degraded = true;
        let planRaw = null;
        try {
            planRaw = JSON.parse(planTail.text);
        }
        catch {
            planRaw = null;
            if (planTail.truncated)
                degraded = true;
        }
        if (planRaw)
            plan = parsePlanJson(planRaw, planTail.mtimeMs);
    }
    const boardWindow = Math.min(MAX_BOARD_FILE_BYTES, budget.remainingBoardBytes);
    if (boardWindow <= 0)
        degraded = true;
    const boardTail = boardWindow > 0 ? await readConversationTail(coordinator, BOARD_PATH, boardWindow) : null;
    if (boardTail) {
        chargeTail(budget, boardTail, boardWindow);
        if (boardTail.truncated)
            degraded = true;
        for (const row of parseJsonLines(boardTail.text).slice(-MAX_BOARD_MESSAGES)) {
            const seq = typeof row.seq === 'number' ? row.seq : Number(row.seq ?? 0);
            const agent = typeof row.agent === 'string' ? row.agent : 'unknown';
            const text = typeof row.text === 'string' ? row.text : '';
            const time = typeof row.time === 'string' || typeof row.time === 'number' ? row.time : '';
            const mentions = extractMentions(text);
            board.push({
                seq: Number.isFinite(seq) ? seq : 0,
                agent,
                text,
                time,
                ...(mentions.length > 0 ? { mentions } : {}),
            });
        }
    }
    return { plan, degraded };
}
/**
 * Roster reads for one snapshot: rank every entry before the cap slices it, then
 * summarize each surviving member inside the shared budget.
 */
async function readRoster(coordinator, budget, contextFor, reads) {
    const rosterRaw = await readConversationJson(coordinator, MEMBERS_PATH);
    if (!rosterRaw || typeof rosterRaw !== 'object' || Array.isArray(rosterRaw))
        return;
    const roster = rosterRaw;
    if (typeof roster.title === 'string' && roster.title.trim())
        reads.swarmTitle = roster.title.trim();
    if (!roster.members || typeof roster.members !== 'object' || Array.isArray(roster.members))
        return;
    // Rank before slicing: a coordinator later in insertion order must survive the
    // cap, because its own conversation is the canonical one for the swarm. The sort
    // is stable, so every other member keeps members.json insertion order.
    const entries = Object.entries(roster.members)
        .sort((a, b) => roleRank(a[1]) - roleRank(b[1]));
    reads.omittedMembers = Math.max(0, entries.length - MAX_SNAPSHOT_MEMBERS);
    for (const [name, val] of entries.slice(0, MAX_SNAPSHOT_MEMBERS)) {
        if (!val || typeof val !== 'object')
            continue;
        const m = val;
        const memberConvId = typeof m.conversation_id === 'string' && isValidConvId(m.conversation_id)
            ? m.conversation_id
            : null;
        const memberCtx = memberConvId ? await contextFor(memberConvId) : null;
        const tr = memberCtx ? await summarizeConversationTranscript(memberCtx, budget) : null;
        if (memberCtx && tr === null)
            reads.degraded = true;
        const wakeMode = typeof m.wake_mode === 'string' ? m.wake_mode : null;
        // A member whose transcript was not read has no observed state: wake_mode
        // says when it may run, never whether it is running right now.
        let state = 'unknown';
        if (Boolean(m.killed))
            state = 'killed';
        else if (tr?.idle === true)
            state = 'waiting';
        else if (tr?.idle === false)
            state = 'working';
        reads.members.push({
            name,
            conversationId: memberConvId,
            model: typeof m.model === 'string' && m.model.trim() ? m.model.trim() : null,
            role: typeof m.role === 'string' && m.role.trim() ? m.role.trim() : null,
            state,
            wakeMode,
            waitSince: typeof m.wait_since === 'number' ? m.wait_since : null,
            lastReadSeq: typeof m.last_read_seq === 'number' ? m.last_read_seq : null,
            ...(tr ? { stepCount: tr.steps } : {}),
            ...(tr?.lastActivity ? { lastActivity: tr.lastActivity } : {}),
            ...(tr?.error ? { error: tr.error } : {}),
            ...(tr?.mtimeMs ? { updatedAt: Math.round(tr.mtimeMs) } : {}),
        });
    }
}
/** Read every swarm file of one snapshot through the shared budget. */
export async function readSwarmSnapshot(coordinator, budget, contextFor) {
    const reads = {
        swarmTitle: null,
        members: [],
        omittedMembers: 0,
        degraded: false,
    };
    const board = [];
    let plan = null;
    if (coordinator) {
        const planAndBoard = await readPlanAndBoard(coordinator, budget, board);
        plan = planAndBoard.plan;
        reads.degraded = planAndBoard.degraded;
        // The member pass arms its own clock: the plan/board read above is charged to
        // the board pool and the snapshot clock, never to the members' window.
        startMemberClock(budget);
        await readRoster(coordinator, budget, contextFor, reads);
    }
    return {
        swarmTitle: reads.swarmTitle,
        plan,
        members: reads.members,
        board,
        omittedMembers: reads.omittedMembers,
        degraded: reads.degraded,
    };
}
//# sourceMappingURL=brain-snapshot.js.map
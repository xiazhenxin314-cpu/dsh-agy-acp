/**
 * One workbench snapshot's swarm reads: members.json, plan.json, and board.jsonl
 * through checked conversation contexts. The plan and the board draw on the board
 * pool, the members on the member pool whose clock is armed when their pass
 * begins, and a member whose transcript was never read reports an unknown state
 * instead of a state guessed from its wake mode.
 *
 * @module host/workbench/brain-snapshot
 */
import type {
  AgySwarmBoardMessage,
  AgySwarmMemberSnapshot,
  AgySwarmPlanSnapshot,
} from '../../shared/workbench-contracts.js'
import type { BrainConversationContext } from './brain-path.js'
import {
  MAX_BOARD_FILE_BYTES,
  MAX_BOARD_MESSAGES,
  MAX_JSON_FILE_BYTES,
  MAX_SNAPSHOT_MEMBERS,
  extractMentions,
  isValidConvId,
  parseJsonLines,
  parsePlanJson,
  readConversationJson,
  readConversationTail,
  startMemberClock,
  summarizeConversationTranscript,
  type TranscriptReadBudget,
} from './brain-parsers.js'

const PLAN_PATH = '.system_generated/swarm/plan.json'
const BOARD_PATH = '.system_generated/swarm/board.jsonl'
const MEMBERS_PATH = '.system_generated/swarm/members.json'

/** What one snapshot's swarm reads produced, plus whether the budget cut it short. */
export interface SwarmSnapshotReads {
  readonly swarmTitle: string | null
  readonly plan: AgySwarmPlanSnapshot | null
  readonly members: readonly AgySwarmMemberSnapshot[]
  readonly board: readonly AgySwarmBoardMessage[]
  readonly omittedMembers: number
  readonly degraded: boolean
}

/** Charge one plan or board tail to their shared allowance, never to the members'.
 * A truncated read spent its whole window: the torn first line was dropped first. */
function chargeTail(
  budget: TranscriptReadBudget,
  tail: { readonly text: string; readonly truncated: boolean },
  windowBytes: number,
): void {
  budget.remainingBoardBytes -= tail.truncated ? windowBytes : Buffer.byteLength(tail.text, 'utf8')
}

/** 0 for the coordinator, 1 for everyone else: ranking puts the coordinator first. */
function roleRank(val: unknown): number {
  if (!val || typeof val !== 'object') return 1
  const role = (val as Record<string, unknown>).role
  return typeof role === 'string' && role.trim() === 'coordinator' ? 0 : 1
}

/**
 * Read the plan and the board first. Each is bounded by its own file limit and
 * charged to the board pool, so the member pass keeps its whole budget; a read
 * the spent pool can no longer pay for is skipped and reported as degraded.
 */
async function readPlanAndBoard(
  coordinator: BrainConversationContext,
  budget: TranscriptReadBudget,
  board: AgySwarmBoardMessage[],
): Promise<{ plan: AgySwarmPlanSnapshot | null; degraded: boolean }> {
  let plan: AgySwarmPlanSnapshot | null = null
  let degraded = false

  const planWindow = Math.min(MAX_JSON_FILE_BYTES, budget.remainingBoardBytes)
  if (planWindow <= 0) degraded = true
  const planTail = planWindow > 0 ? await readConversationTail(coordinator, PLAN_PATH, planWindow) : null
  if (planTail) {
    chargeTail(budget, planTail, planWindow)
    if (planTail.truncated) degraded = true
    let planRaw: unknown = null
    try {
      planRaw = JSON.parse(planTail.text) as unknown
    } catch {
      planRaw = null
      if (planTail.truncated) degraded = true
    }
    if (planRaw) plan = parsePlanJson(planRaw, planTail.mtimeMs)
  }

  const boardWindow = Math.min(MAX_BOARD_FILE_BYTES, budget.remainingBoardBytes)
  if (boardWindow <= 0) degraded = true
  const boardTail = boardWindow > 0 ? await readConversationTail(coordinator, BOARD_PATH, boardWindow) : null
  if (boardTail) {
    chargeTail(budget, boardTail, boardWindow)
    if (boardTail.truncated) degraded = true
    for (const row of parseJsonLines(boardTail.text).slice(-MAX_BOARD_MESSAGES)) {
      const seq = typeof row.seq === 'number' ? row.seq : Number(row.seq ?? 0)
      const agent = typeof row.agent === 'string' ? row.agent : 'unknown'
      const text = typeof row.text === 'string' ? row.text : ''
      const time = typeof row.time === 'string' || typeof row.time === 'number' ? row.time : ''
      const mentions = extractMentions(text)
      board.push({
        seq: Number.isFinite(seq) ? seq : 0,
        agent,
        text,
        time,
        ...(mentions.length > 0 ? { mentions } : {}),
      })
    }
  }
  return { plan, degraded }
}

/**
 * Roster reads for one snapshot: rank every entry before the cap slices it, then
 * summarize each surviving member inside the shared budget.
 */
async function readRoster(
  coordinator: BrainConversationContext,
  budget: TranscriptReadBudget,
  contextFor: (convId: string) => Promise<BrainConversationContext | null>,
  reads: { swarmTitle: string | null; members: AgySwarmMemberSnapshot[]; omittedMembers: number; degraded: boolean },
): Promise<void> {
  const rosterRaw = await readConversationJson(coordinator, MEMBERS_PATH)
  if (!rosterRaw || typeof rosterRaw !== 'object' || Array.isArray(rosterRaw)) return
  const roster = rosterRaw as { title?: unknown; members?: unknown }
  if (typeof roster.title === 'string' && roster.title.trim()) reads.swarmTitle = roster.title.trim()
  if (!roster.members || typeof roster.members !== 'object' || Array.isArray(roster.members)) return

  // Rank before slicing: a coordinator later in insertion order must survive the
  // cap, because its own conversation is the canonical one for the swarm. The sort
  // is stable, so every other member keeps members.json insertion order.
  const entries = Object.entries(roster.members as Record<string, unknown>)
    .sort((a, b) => roleRank(a[1]) - roleRank(b[1]))
  reads.omittedMembers = Math.max(0, entries.length - MAX_SNAPSHOT_MEMBERS)

  for (const [name, val] of entries.slice(0, MAX_SNAPSHOT_MEMBERS)) {
    if (!val || typeof val !== 'object') continue
    const m = val as Record<string, unknown>
    const memberConvId = typeof m.conversation_id === 'string' && isValidConvId(m.conversation_id)
      ? m.conversation_id
      : null
    const memberCtx = memberConvId ? await contextFor(memberConvId) : null
    const tr = memberCtx ? await summarizeConversationTranscript(memberCtx, budget) : null
    if (memberCtx && tr === null) reads.degraded = true
    const wakeMode = typeof m.wake_mode === 'string' ? m.wake_mode : null

    // A member whose transcript was not read has no observed state: wake_mode
    // says when it may run, never whether it is running right now.
    let state: AgySwarmMemberSnapshot['state'] = 'unknown'
    if (Boolean(m.killed)) state = 'killed'
    else if (tr?.idle === true) state = 'waiting'
    else if (tr?.idle === false) state = 'working'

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
    })
  }
}

/** Read every swarm file of one snapshot through the shared budget. */
export async function readSwarmSnapshot(
  coordinator: BrainConversationContext | null,
  budget: TranscriptReadBudget,
  contextFor: (convId: string) => Promise<BrainConversationContext | null>,
): Promise<SwarmSnapshotReads> {
  const reads = {
    swarmTitle: null as string | null,
    members: [] as AgySwarmMemberSnapshot[],
    omittedMembers: 0,
    degraded: false,
  }
  const board: AgySwarmBoardMessage[] = []
  let plan: AgySwarmPlanSnapshot | null = null
  if (coordinator) {
    const planAndBoard = await readPlanAndBoard(coordinator, budget, board)
    plan = planAndBoard.plan
    reads.degraded = planAndBoard.degraded
    // The member pass arms its own clock: the plan/board read above is charged to
    // the board pool and the snapshot clock, never to the members' window.
    startMemberClock(budget)
    await readRoster(coordinator, budget, contextFor, reads)
  }
  return {
    swarmTitle: reads.swarmTitle,
    plan,
    members: reads.members,
    board,
    omittedMembers: reads.omittedMembers,
    degraded: reads.degraded,
  }
}

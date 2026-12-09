/** Pure filesystem, JSONL, transcript, and plan parsers for AgyBrainReader. */
import { lstat, readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { extname, join, relative, sep } from 'node:path'
import { API_WORKBENCH_ARTIFACT_PATH } from '../../shared/constants.js'
import type { AgyArtifactRef, AgySwarmPlanSnapshot, AgySwarmPlanTask } from '../../shared/workbench-contracts.js'
import {
  type BrainConversationContext,
  isConversationDirIntact,
  readConversationBytes,
  readConversationTailBytes,
} from './brain-path.js'


const UUID_OR_ID_RE = /^[0-9a-f-]{8,128}$/i
const V1_REALM_RE = /^[A-Za-z0-9_-]{1,64}$/
const V1_ACTOR_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}(?:@[A-Za-z0-9][A-Za-z0-9_.-]{0,63})?$/
const V1_LEAF_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/

export const MAX_JSON_FILE_BYTES = 256 * 1024
export const MAX_BOARD_FILE_BYTES = 2 * 1024 * 1024
export const MAX_BOARD_MESSAGES = 250
export const MAX_TRANSCRIPT_TAIL_BYTES = 1024 * 1024
export const MAX_TRANSCRIPT_ENTRIES = 200
export const MAX_ARTIFACT_BYTES = 20 * 1024 * 1024
/** Most servable artifacts one conversation scan may report. */
export const MAX_CONV_ARTIFACTS = 32
/** Most roster members one workbench snapshot may describe. */
export const MAX_SNAPSHOT_MEMBERS = 64
/** Most live subagent conversations one workbench snapshot may inspect on disk. */
export const MAX_LIVE_SUBAGENT_SCANS = 16
/** Most directory entries one artifact scan may stat, across every level it walks. */
export const MAX_SCAN_ENTRIES = 512

/** Largest transcript tail one member summary reads. */
const MEMBER_TRANSCRIPT_BYTES = 256 * 1024

/** Bytes one snapshot always keeps for member transcripts and live-subagent scans. */
export const MEMBER_TRANSCRIPT_BUDGET = 2 * 1024 * 1024

/** Bytes the plan and the board may read; they never draw on the member allowance. */
export const BOARD_READ_BUDGET = MAX_BOARD_FILE_BYTES + MAX_JSON_FILE_BYTES

/** Wall clock one read pass may spend; the member pass arms a fresh window of its own. */
const READ_PASS_MS = 200

/**
 * Two byte pools, one scan count, and one wall clock. Member transcripts and
 * live-subagent scans draw on `remainingBytes`; the plan and the board draw on
 * `remainingBoardBytes`, each still bounded by its own file limit, so a board at
 * its cap can never starve the MEMBER_TRANSCRIPT_BUDGET kept for the members.
 * The clock is armed when the snapshot opens and re-armed when the member pass
 * begins, so a slow plan/board read never spends the members' window.
 */
export interface TranscriptReadBudget {
  /** Bytes left for member transcripts and live-subagent scans. */
  remainingBytes: number
  /** Bytes left for the plan and the board, which are each capped by their own file limit. */
  remainingBoardBytes: number
  /** Live-subagent artifact scans this snapshot may still run. */
  remainingScans: number
  /** Wall-clock instant (ms) after which the current pass stops reading. */
  deadline: number
}

/** One snapshot's allowance: two byte pools, a bounded scan count, and a bounded wall clock. */
export function createSnapshotReadBudget(): TranscriptReadBudget {
  return {
    remainingBytes: MEMBER_TRANSCRIPT_BUDGET,
    remainingBoardBytes: BOARD_READ_BUDGET,
    remainingScans: MAX_LIVE_SUBAGENT_SCANS,
    deadline: Date.now() + READ_PASS_MS,
  }
}

/** Re-arm the wall clock as the member pass begins: plan/board read time is not charged to it. */
export function startMemberClock(budget: TranscriptReadBudget): void {
  budget.deadline = Date.now() + READ_PASS_MS
}

export function transcriptBudgetExhausted(budget: TranscriptReadBudget): boolean {
  return budget.remainingBytes <= 0 || Date.now() > budget.deadline
}

/** Take one live-subagent scan: it costs a scan slot and the member clock, never transcript bytes. */
export function chargeSnapshotScan(budget: TranscriptReadBudget): boolean {
  if (budget.remainingScans <= 0 || Date.now() > budget.deadline) return false
  budget.remainingScans -= 1
  return true
}

export const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
}

/** SVG is deliberately absent: active markup is never served inline as a brain artifact. */
export const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif'])

export const REJECTED_ARTIFACT_EXTENSIONS = new Set(['.svg', '.svgz', '.html', '.htm'])

export function isValidConvId(convId: string): boolean {
  if (!convId || convId.includes('..') || convId.includes('\0') || convId.includes('\\') || convId.includes('%')) {
    return false
  }
  if (UUID_OR_ID_RE.test(convId)) return true
  if (convId.startsWith('v1/')) {
    const parts = convId.split('/')
    return (
      parts.length === 4
      && V1_REALM_RE.test(parts[1] ?? '')
      && V1_ACTOR_RE.test(parts[2] ?? '')
      && V1_LEAF_RE.test(parts[3] ?? '')
    )
  }
  return false
}

export function defaultBrainRoots(): string[] {
  return [join(homedir(), '.gemini', 'antigravity-cli', 'brain')]
}

export function parseJsonLines(text: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = []
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim()
    if (!line) continue
    try {
      const parsed = JSON.parse(line) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        out.push(parsed as Record<string, unknown>)
      }
    } catch {
      // Skip torn final lines or corrupt JSONL rows.
    }
  }
  return out
}

export function oneLine(text: string, maxLen = 120): string {
  const cleaned = text.replace(/\s+/g, ' ').trim()
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1).trimEnd()}…` : cleaned
}

export function extractMentions(text: string): string[] {
  const matches = text.matchAll(/@([a-z0-9][a-z0-9_-]*)/gi)
  const seen = new Set<string>()
  const out: string[] = []
  for (const m of matches) {
    const name = m[1]?.toLowerCase()
    if (name && !seen.has(name)) {
      seen.add(name)
      out.push(name)
    }
  }
  return out
}

export function toArtifactUrl(convId: string, relPath: string): string {
  return `${API_WORKBENCH_ARTIFACT_PATH}?convId=${encodeURIComponent(convId)}&file=${encodeURIComponent(relPath)}`
}

export function extractConvIdFromTextOrRecord(val: unknown): string | null {
  if (typeof val === 'string') {
    const brainMatch = val.match(/[/\\]brain[/\\]([0-9a-f-]{8,128})(?:[/\\]|$)/i)
    if (brainMatch?.[1] && isValidConvId(brainMatch[1])) return brainMatch[1]
    const convMatch = val.match(/\b([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/i)
    if (convMatch?.[1] && isValidConvId(convMatch[1])) return convMatch[1]
    return null
  }
  if (!val || typeof val !== 'object') return null
  const obj = val as Record<string, unknown>
  for (const k of ['conversationId', 'conversation_id', 'childConversationId', 'child_conversation_id', 'sessionId']) {
    const candidate = obj[k]
    if (typeof candidate === 'string' && isValidConvId(candidate)) return candidate
  }
  for (const k of ['output', 'result', 'metadata', 'data']) {
    if (k in obj) {
      const nested = extractConvIdFromTextOrRecord(obj[k])
      if (nested) return nested
    }
  }
  return null
}

/** Read JSON through a checked conversation context, never an independently derived path. */
export async function readConversationJson(
  ctx: BrainConversationContext | null,
  relPath: string,
  maxBytes = MAX_JSON_FILE_BYTES,
): Promise<unknown | null> {
  if (!ctx) return null
  const read = await readConversationBytes(ctx, relPath, maxBytes)
  if (read.kind !== 'ok') return null
  try {
    return JSON.parse(read.buffer.toString('utf8')) as unknown
  } catch {
    return null
  }
}

/** Read a bounded tail through a checked conversation context. */
export async function readConversationTail(
  ctx: BrainConversationContext | null,
  relPath: string,
  maxBytes: number,
): Promise<{ text: string; truncated: boolean; mtimeMs: number } | null> {
  if (!ctx) return null
  const read = await readConversationTailBytes(ctx, relPath, maxBytes)
  return read.kind === 'ok' ? { text: read.text, truncated: read.truncated, mtimeMs: read.mtimeMs } : null
}

const EMPTY_TRANSCRIPT_SUMMARY = {
  steps: 0,
  lastActivity: null as string | null,
  error: null as string | null,
  idle: null as boolean | null,
  mtimeMs: 0,
}

function summarizeRows(rows: readonly Record<string, unknown>[], mtimeMs: number): {
  steps: number
  lastActivity: string | null
  error: string | null
  idle: boolean | null
  mtimeMs: number
} {
  let steps = rows.length
  let lastActivity: string | null = null
  let error: string | null = null
  let idle: boolean | null = null

  for (let i = rows.length - 1; i >= 0; i--) {
    const step = rows[i]!
    const idx = step.step_index
    if (typeof idx === 'number' && Number.isFinite(idx) && idx >= 0) {
      steps = Math.max(steps, Math.floor(idx) + 1 + (rows.length - 1 - i))
    }
    const type = typeof step.type === 'string' ? step.type : ''
    if (error === null && type === 'ERROR_MESSAGE') {
      const msg = typeof step.error === 'string' ? step.error : typeof step.message === 'string' ? step.message : 'Model error'
      error = oneLine(msg, 200)
    }
    if (lastActivity === null && type === 'PLANNER_RESPONSE') {
      const calls = Array.isArray(step.tool_calls) ? step.tool_calls : []
      if (calls.length > 0) {
        const lastCall = calls[calls.length - 1] as Record<string, unknown> | undefined
        const callName = typeof lastCall?.name === 'string' ? lastCall.name : ''
        if (callName === 'swarm_wait') lastActivity = 'Waiting for board posts'
        else if (callName === 'read_board') lastActivity = 'Reading the board'
        else if (callName === 'post_message') lastActivity = 'Posting to the board'
        else if (callName) lastActivity = callName
      } else if (typeof step.thinking === 'string' && step.thinking.trim()) {
        const headingMatch = [...step.thinking.matchAll(/(?:^|\n)\s*\*\*([^*\n]{3,96})\*\*\s*(?=\n|$)/g)]
        const lastHeading = headingMatch[headingMatch.length - 1]?.[1]
        lastActivity = lastHeading ? oneLine(lastHeading, 96) : oneLine(step.thinking, 96)
      } else if (typeof step.content === 'string' && step.content.trim()) {
        lastActivity = oneLine(step.content, 96)
      }
    }
    if (idle === null && i === rows.length - 1) {
      if (type === 'PLANNER_RESPONSE') {
        const calls = Array.isArray(step.tool_calls) ? step.tool_calls : []
        idle = calls.length === 0
      } else if (type === 'GENERIC') {
        // Check if previous PLANNER_RESPONSE ended with swarm_wait DONE
        for (let j = i - 1; j >= 0; j--) {
          const prev = rows[j]!
          if (prev.type === 'GENERIC') continue
          if (prev.type === 'PLANNER_RESPONSE') {
            const calls = Array.isArray(prev.tool_calls) ? prev.tool_calls : []
            const waitIdx = calls.findIndex((c) => (c as Record<string, unknown>)?.name === 'swarm_wait')
            idle = waitIdx >= 0 && step.status === 'DONE'
          }
          break
        }
      } else if (type === 'USER_INPUT') {
        idle = false
      }
    }
    if (lastActivity !== null && error !== null && idle !== null) break
  }

  return { steps, lastActivity, error, idle, mtimeMs }
}

/**
 * Summarize a member/worker transcript through a checked conversation context.
 * Returns null when the context is absent or the caller's snapshot budget is
 * spent, so a large roster degrades instead of reading every transcript.
 */
export async function summarizeConversationTranscript(
  ctx: BrainConversationContext | null,
  budget?: TranscriptReadBudget,
): Promise<{
  steps: number
  lastActivity: string | null
  error: string | null
  idle: boolean | null
  mtimeMs: number
} | null> {
  if (!ctx || (budget && transcriptBudgetExhausted(budget))) return null
  const maxBytes = budget ? Math.min(MEMBER_TRANSCRIPT_BYTES, budget.remainingBytes) : MEMBER_TRANSCRIPT_BYTES
  // A budget-clipped tail would understate a member's steps: spend only full reads.
  if (maxBytes < MEMBER_TRANSCRIPT_BYTES) return null
  const tail = await readConversationTail(ctx, '.system_generated/logs/transcript.jsonl', maxBytes)
  if (budget && tail) budget.remainingBytes -= Buffer.byteLength(tail.text, 'utf8')
  return tail ? summarizeRows(parseJsonLines(tail.text), tail.mtimeMs) : EMPTY_TRANSCRIPT_SUMMARY
}

export function parsePlanJson(raw: unknown, mtimeMs?: number): AgySwarmPlanSnapshot | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const obj = raw as Record<string, unknown>

  let goal: string | null = null
  if (typeof obj.goal === 'string') {
    goal = obj.goal.trim() || null
  } else if (obj.goal && typeof obj.goal === 'object') {
    const g = obj.goal as Record<string, unknown>
    const title = typeof g.title === 'string' ? g.title.trim() : ''
    const line = typeof g.line === 'string' ? g.line.trim() : ''
    goal = [title, line].filter(Boolean).join(' — ') || null
  }

  const tasks: AgySwarmPlanTask[] = []
  if (Array.isArray(obj.tasks)) {
    for (let i = 0; i < obj.tasks.length; i++) {
      const item = obj.tasks[i]
      if (!item || typeof item !== 'object') continue
      const t = item as Record<string, unknown>
      tasks.push({
        id: typeof t.id === 'string' ? t.id : `task-${i + 1}`,
        title: typeof t.title === 'string' ? t.title : String(t.name ?? t.id ?? `Task ${i + 1}`),
        status: typeof t.status === 'string' ? t.status : 'pending',
        ...(typeof t.owner === 'string' ? { owner: t.owner } : {}),
        ...(Array.isArray(t.dependsOn)
          ? { dependsOn: t.dependsOn.filter((d): d is string => typeof d === 'string') }
          : {}),
      })
    }
  } else if (obj.tasks && typeof obj.tasks === 'object') {
    for (const [k, v] of Object.entries(obj.tasks as Record<string, unknown>)) {
      if (typeof v === 'string') {
        tasks.push({ id: k, title: v, status: 'in_progress', owner: k })
      } else if (v && typeof v === 'object') {
        const t = v as Record<string, unknown>
        tasks.push({
          id: typeof t.id === 'string' ? t.id : k,
          title: typeof t.title === 'string' ? t.title : k,
          status: typeof t.status === 'string' ? t.status : 'pending',
          owner: typeof t.owner === 'string' ? t.owner : k,
        })
      }
    }
  }

  const threads: NonNullable<AgySwarmPlanSnapshot['threads']>[number][] = []
  if (Array.isArray(obj.threads)) {
    for (let i = 0; i < obj.threads.length; i++) {
      const item = obj.threads[i]
      if (!item || typeof item !== 'object') continue
      const th = item as Record<string, unknown>
      const participantsRaw = Array.isArray(th.participants)
        ? th.participants
        : Array.isArray(th.tasks)
          ? th.tasks
          : undefined
      threads.push({
        id: typeof th.id === 'string' ? th.id : `thread-${i + 1}`,
        title: typeof th.title === 'string' ? th.title : String(th.goal ?? `Thread ${i + 1}`),
        ...(participantsRaw
          ? { participants: participantsRaw.filter((p): p is string => typeof p === 'string') }
          : {}),
      })
    }
  }

  if (!goal && tasks.length === 0 && threads.length === 0) return null
  return {
    goal,
    tasks,
    ...(threads.length > 0 ? { threads } : {}),
    ...(mtimeMs ? { updatedAt: mtimeMs } : {}),
  }
}

/**
 * Pure read-only parsers for Antigravity brain files: JSON/JSONL normalization,
 * bounded transcript tails and summaries, plan normalization, and a bounded
 * artifact scan of one checked conversation directory. No reader instance,
 * live state, HTTP surface, or path derivation beyond a checked context lives here.
 */

/**
 * Scan one checked conversation for servable raster images; links are never followed.
 * The newest artifacts win: a directory's entries are ranked by mtime before the cap
 * applies, so a busy conversation never hides the file that was just produced.
 */
export async function scanConvDirArtifacts(ctx: BrainConversationContext | null): Promise<AgyArtifactRef[]> {
  if (!ctx) return []
  const out: AgyArtifactRef[] = []
  let idx = 0
  let visited = 0

  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > 2 || out.length >= MAX_CONV_ARTIFACTS || visited >= MAX_SCAN_ENTRIES) return
    if (!(await isConversationDirIntact(ctx))) return
    let before
    try {
      before = await lstat(dir)
    } catch {
      return
    }
    if (!before.isDirectory() || before.isSymbolicLink()) return
    let entries: string[]
    try {
      entries = await readdir(dir)
    } catch {
      return
    }
    let after
    try {
      after = await lstat(dir)
    } catch {
      return
    }
    // Refuse a directory swapped between listing and enumeration.
    if (after.dev !== before.dev || after.ino !== before.ino) return

    const files: Array<{ name: string; full: string; mtimeMs: number }> = []
    const subdirs: string[] = []
    for (const name of entries) {
      // One scan stats at most MAX_SCAN_ENTRIES entries in total: a wide tree
      // stops at the budget instead of walking every level it was given.
      if (visited >= MAX_SCAN_ENTRIES) break
      visited += 1
      if (name === '.system_generated' || name.startsWith('.')) continue
      const full = join(dir, name)
      let st
      try {
        st = await lstat(full)
      } catch {
        continue
      }
      if (st.isSymbolicLink()) continue
      if (st.isDirectory()) {
        subdirs.push(full)
        continue
      }
      if (!st.isFile()) continue
      const ext = extname(name).toLowerCase()
      if (!IMAGE_EXTENSIONS.has(ext) || REJECTED_ARTIFACT_EXTENSIONS.has(ext)) continue
      files.push({ name, full, mtimeMs: st.mtimeMs })
    }

    files.sort((a, b) => b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name))
    for (const file of files) {
      if (out.length >= MAX_CONV_ARTIFACTS) return
      const relPath = relative(ctx.dir, file.full).split(sep).join('/')
      out.push({
        id: `disk-${++idx}`,
        name: file.name,
        mimeType: MIME_BY_EXT[extname(file.name).toLowerCase()] ?? 'image/png',
        path: relPath,
        uri: toArtifactUrl(ctx.convId, relPath),
      })
    }
    for (const sub of subdirs) await walk(sub, depth + 1)
  }

  await walk(ctx.dir, 0)
  return out
}

/** Pure filesystem, JSONL, transcript, and plan parsers for AgyBrainReader. */
import {
  closeSync,
  existsSync,
  fstatSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync,
  statSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, extname, isAbsolute, join, relative, resolve as resolvePath, sep } from 'node:path'
import { API_WORKBENCH_ARTIFACT_PATH } from '../../shared/constants.js'
import type {
  AgyArtifactRef,
  AgySubagentItem,
  AgySwarmBoardMessage,
  AgySwarmMemberSnapshot,
  AgySwarmPlanSnapshot,
  AgySwarmPlanTask,
  AgyTranscriptEntry,
  AgyWorkbenchSnapshot,
} from '../../shared/contracts.js'
import type { AcpSessionStore } from '../acp/session-store.js'
import type { ExtendedAcpToolMeta, MergedAcpToolState } from '../acp/tool-mapper.js'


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

export const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
}

export const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg'])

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

export function readTailText(filePath: string, maxBytes: number): { text: string; truncated: boolean; mtimeMs: number } | null {
  let fd = -1
  try {
    fd = openSync(filePath, 'r')
    const st = fstatSync(fd)
    if (!st.isFile()) return null
    const size = st.size
    if (size === 0) return { text: '', truncated: false, mtimeMs: st.mtimeMs }
    const toRead = Math.min(size, maxBytes)
    const start = size - toRead
    const buf = Buffer.allocUnsafe(toRead)
    let offset = 0
    while (offset < toRead) {
      const n = readSync(fd, buf, offset, toRead - offset, start + offset)
      if (n <= 0) break
      offset += n
    }
    let text = buf.subarray(0, offset).toString('utf8')
    const truncated = start > 0
    if (truncated) {
      const firstNl = text.indexOf('\n')
      text = firstNl >= 0 ? text.slice(firstNl + 1) : ''
    }
    return { text, truncated, mtimeMs: st.mtimeMs }
  } catch {
    return null
  } finally {
    if (fd >= 0) {
      try {
        closeSync(fd)
      } catch {
        // ignore
      }
    }
  }
}

export function safeReadJson(filePath: string, maxBytes = MAX_JSON_FILE_BYTES): unknown | null {
  try {
    const st = statSync(filePath)
    if (!st.isFile() || st.size > maxBytes) return null
    const text = readFileSync(filePath, 'utf8')
    return JSON.parse(text) as unknown
  } catch {
    return null
  }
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

export function summarizeTranscriptFile(filePath: string): {
  steps: number
  lastActivity: string | null
  error: string | null
  idle: boolean | null
  mtimeMs: number
} {
  const tail = readTailText(filePath, 256 * 1024)
  if (!tail) {
    return { steps: 0, lastActivity: null, error: null, idle: null, mtimeMs: 0 }
  }
  const rows = parseJsonLines(tail.text)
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

  return { steps, lastActivity, error, idle, mtimeMs: tail.mtimeMs }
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
 * Pure-Node, strictly read-only reader for Antigravity CLI brain artifacts:
 * - `~/.gemini/antigravity-cli/brain/<convId>/.system_generated/swarm/` (`members.json`, `board.jsonl`, `plan.json`)
 * - `~/.gemini/antigravity-cli/brain/<convId>/.system_generated/logs/transcript.jsonl`
 * - Safe image/artifact file serving with strict `realpath` traversal guard
 * - Live in-memory subagent tracker fed from ACP `invoke_subagent` & `swarm` tool updates
 */


export function scanConvDirArtifacts(convDir: string | null, convId: string): AgyArtifactRef[] {
    if (!convDir) return []
    const out: AgyArtifactRef[] = []
    let idx = 0

    const walk = (dir: string, depth: number): void => {
      if (depth > 2 || out.length >= 32) return
      let entries: string[]
      try {
        entries = readdirSync(dir)
      } catch {
        return
      }
      for (const name of entries) {
        if (name === '.system_generated' || name.startsWith('.')) continue
        const full = join(dir, name)
        try {
          const st = statSync(full)
          if (st.isDirectory()) {
            walk(full, depth + 1)
          } else if (st.isFile()) {
            const ext = extname(name).toLowerCase()
            if (IMAGE_EXTENSIONS.has(ext)) {
              const relPath = relative(convDir, full).split(sep).join('/')
              out.push({
                id: `disk-${++idx}`,
                name,
                mimeType: MIME_BY_EXT[ext] ?? 'image/png',
                path: relPath,
                uri: toArtifactUrl(convId, relPath),
              })
            }
          }
        } catch {
          // ignore unreadable entries
        }
      }
    }

    walk(convDir, 0)
    return out
  }


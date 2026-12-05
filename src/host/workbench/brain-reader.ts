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

const MAX_JSON_FILE_BYTES = 256 * 1024
const MAX_BOARD_FILE_BYTES = 2 * 1024 * 1024
const MAX_BOARD_MESSAGES = 250
const MAX_TRANSCRIPT_TAIL_BYTES = 1024 * 1024
const MAX_TRANSCRIPT_ENTRIES = 200
const MAX_ARTIFACT_BYTES = 20 * 1024 * 1024

const MIME_BY_EXT: Record<string, string> = {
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

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg'])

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

function defaultBrainRoots(): string[] {
  return [join(homedir(), '.gemini', 'antigravity-cli', 'brain')]
}

function readTailText(filePath: string, maxBytes: number): { text: string; truncated: boolean; mtimeMs: number } | null {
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

function safeReadJson(filePath: string, maxBytes = MAX_JSON_FILE_BYTES): unknown | null {
  try {
    const st = statSync(filePath)
    if (!st.isFile() || st.size > maxBytes) return null
    const text = readFileSync(filePath, 'utf8')
    return JSON.parse(text) as unknown
  } catch {
    return null
  }
}

function parseJsonLines(text: string): Record<string, unknown>[] {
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

function oneLine(text: string, maxLen = 120): string {
  const cleaned = text.replace(/\s+/g, ' ').trim()
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1).trimEnd()}…` : cleaned
}

function extractMentions(text: string): string[] {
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

function toArtifactUrl(convId: string, relPath: string): string {
  return `${API_WORKBENCH_ARTIFACT_PATH}?convId=${encodeURIComponent(convId)}&file=${encodeURIComponent(relPath)}`
}

function extractConvIdFromTextOrRecord(val: unknown): string | null {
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

function summarizeTranscriptFile(filePath: string): {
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

function parsePlanJson(raw: unknown, mtimeMs?: number): AgySwarmPlanSnapshot | null {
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
export class AgyBrainReader {
  private readonly roots: readonly string[]
  private readonly liveSubagents = new Map<string, Map<string, AgySubagentItem>>()

  constructor(
    private readonly sessionStore?: AcpSessionStore,
    brainRoots?: readonly string[],
  ) {
    this.roots = brainRoots && brainRoots.length > 0 ? brainRoots : defaultBrainRoots()
  }

  clearSession(dshSessionId: string): void {
    this.liveSubagents.delete(dshSessionId)
  }

  recordToolUpdate(input: {
    readonly dshSessionId: string
    readonly acpSessionId: string
    readonly state: MergedAcpToolState
    readonly meta: ExtendedAcpToolMeta
  }): void {
    const toolName = (input.state.name ?? input.meta.toolName ?? '').trim()
    if (toolName !== 'invoke_subagent') return

    const rawIn = (input.state.rawInput && typeof input.state.rawInput === 'object'
      ? input.state.rawInput
      : {}) as Record<string, unknown>

    const agentName = String(
      rawIn.TypeName
      ?? rawIn.Role
      ?? rawIn.SubagentType
      ?? rawIn.subagent_type
      ?? rawIn.agentName
      ?? rawIn.agent
      ?? rawIn.name
      ?? rawIn.type
      ?? 'subagent',
    ).trim() || 'subagent'

    const roleLabel = typeof rawIn.Role === 'string' && rawIn.Role.trim()
      ? rawIn.Role.trim()
      : undefined
    const rawTask = rawIn.Prompt ?? rawIn.Task ?? rawIn.task ?? rawIn.prompt ?? rawIn.description
    const title = typeof rawTask === 'string' && rawTask.trim()
      ? oneLine(rawTask, 120)
      : input.state.title

    const conversationId =
      extractConvIdFromTextOrRecord(input.state.rawOutput)
      ?? extractConvIdFromTextOrRecord(input.meta.outputText)
      ?? null

    const artifacts = this.buildArtifactRefs(input.meta, conversationId ?? input.acpSessionId)

    let sessionMap = this.liveSubagents.get(input.dshSessionId)
    if (!sessionMap) {
      sessionMap = new Map()
      this.liveSubagents.set(input.dshSessionId, sessionMap)
    }

    const prev = sessionMap.get(input.state.acpToolCallId)
    const now = Date.now()
    const isTerminal = input.state.status === 'completed' || input.state.status === 'failed'

    const fallbackActivity = prev?.lastActivity ?? (roleLabel && roleLabel !== agentName ? roleLabel : undefined)
    const item: AgySubagentItem = {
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
    }

    sessionMap.set(input.state.acpToolCallId, item)
  }

  private buildArtifactRefs(meta: ExtendedAcpToolMeta, fallbackConvId: string): AgyArtifactRef[] {
    const out: AgyArtifactRef[] = []
    const seen = new Set<string>()
    let idx = 0

    for (const img of meta.images ?? []) {
      const resolved = img.savedPath ? this.resolveBrainArtifactFromAbsPath(img.savedPath) : null
      const uri = resolved
        ? toArtifactUrl(resolved.convId, resolved.relPath)
        : img.uri
      const key = uri ?? img.savedPath ?? `img-${idx}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push({
        id: `art-${++idx}`,
        name: img.name ?? (img.savedPath ? basename(img.savedPath) : `image-${idx}`),
        mimeType: img.mimeType,
        ...(resolved ? { path: resolved.relPath } : img.savedPath ? { path: img.savedPath } : {}),
        ...(uri ? { uri } : {}),
      })
    }

    for (const res of meta.resources ?? []) {
      const key = res.uri
      if (!key || seen.has(key)) continue
      seen.add(key)
      out.push({
        id: `res-${++idx}`,
        name: res.title ?? res.name ?? basename(res.uri),
        mimeType: res.mimeType ?? 'application/octet-stream',
        uri: res.uri,
      })
    }

    if (out.length === 0 && isValidConvId(fallbackConvId)) {
      // No explicit artifacts attached; leave empty unless disk scan is performed in transcript/workbench.
    }
    return out
  }

  private resolveBrainArtifactFromAbsPath(absPath: string): { convId: string; relPath: string } | null {
    if (!absPath || !isAbsolute(absPath)) return null
    for (const root of this.roots) {
      const resolvedRoot = resolvePath(root)
      const resolvedTarget = resolvePath(absPath)
      const rootPrefix = resolvedRoot.endsWith(sep) ? resolvedRoot : resolvedRoot + sep
      if (!resolvedTarget.startsWith(rootPrefix)) continue
      const rel = relative(resolvedRoot, resolvedTarget)
      const parts = rel.split(sep).filter(Boolean)
      if (parts.length < 2) continue
      if (parts[0] === 'v1' && parts.length >= 5) {
        const convId = parts.slice(0, 4).join('/')
        const relPath = parts.slice(4).join('/')
        if (isValidConvId(convId) && relPath) return { convId, relPath }
      } else if (isValidConvId(parts[0]!)) {
        const convId = parts[0]!
        const relPath = parts.slice(1).join('/')
        if (relPath) return { convId, relPath }
      }
    }
    return null
  }

  private findConvDir(convId: string): string | null {
    if (!isValidConvId(convId)) return null
    const segments = convId.split('/')
    for (const root of this.roots) {
      const resolvedRoot = resolvePath(root)
      const candidate = resolvePath(resolvedRoot, ...segments)
      const rootPrefix = resolvedRoot.endsWith(sep) ? resolvedRoot : resolvedRoot + sep
      if (!candidate.startsWith(rootPrefix)) continue
      try {
        if (existsSync(candidate) && statSync(candidate).isDirectory()) {
          return candidate
        }
      } catch {
        // continue checking other roots
      }
    }
    return null
  }

  private scanConversationArtifacts(convId: string): AgyArtifactRef[] {
    const convDir = this.findConvDir(convId)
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

  getWorkbenchSnapshot(dshSessionId: string): AgyWorkbenchSnapshot {
    const acpSessionId = this.sessionStore?.get(dshSessionId)?.acpSessionId ?? null
    const convDir = acpSessionId ? this.findConvDir(acpSessionId) : null
    const swarmDir = convDir ? join(convDir, '.system_generated', 'swarm') : null

    let swarmTitle: string | null = null
    let plan: AgySwarmPlanSnapshot | null = null
    const members: AgySwarmMemberSnapshot[] = []
    const board: AgySwarmBoardMessage[] = []

    if (swarmDir && existsSync(swarmDir)) {
      const membersRaw = safeReadJson(join(swarmDir, 'members.json'))
      if (membersRaw && typeof membersRaw === 'object' && !Array.isArray(membersRaw)) {
        const roster = membersRaw as { title?: unknown; members?: unknown }
        if (typeof roster.title === 'string' && roster.title.trim()) {
          swarmTitle = roster.title.trim()
        }
        if (roster.members && typeof roster.members === 'object' && !Array.isArray(roster.members)) {
          for (const [name, val] of Object.entries(roster.members as Record<string, unknown>)) {
            if (!val || typeof val !== 'object') continue
            const m = val as Record<string, unknown>
            const memberConvId = typeof m.conversation_id === 'string' && isValidConvId(m.conversation_id)
              ? m.conversation_id
              : null
            const memberConvDir = memberConvId ? this.findConvDir(memberConvId) : null
            const trPath = memberConvDir ? join(memberConvDir, '.system_generated', 'logs', 'transcript.jsonl') : null
            const tr = trPath ? summarizeTranscriptFile(trPath) : null
            const wakeMode = typeof m.wake_mode === 'string' ? m.wake_mode : null
            const killed = Boolean(m.killed)

            let state: AgySwarmMemberSnapshot['state'] = 'unknown'
            if (killed) state = 'killed'
            else if (tr?.idle === true) state = 'waiting'
            else if (tr?.idle === false) state = 'working'
            else if (wakeMode === 'mentions' || wakeMode === 'anything') state = 'waiting'
            else if (wakeMode) state = 'working'

            members.push({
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
          members.sort((a, b) => (a.role === 'coordinator' ? 0 : 1) - (b.role === 'coordinator' ? 0 : 1) || a.name.localeCompare(b.name))
        }
      }

      const planPath = join(swarmDir, 'plan.json')
      const planRaw = safeReadJson(planPath)
      if (planRaw) {
        let mtime = 0
        try {
          mtime = statSync(planPath).mtimeMs
        } catch {
          // ignore
        }
        plan = parsePlanJson(planRaw, mtime)
      }

      const boardTail = readTailText(join(swarmDir, 'board.jsonl'), MAX_BOARD_FILE_BYTES)
      if (boardTail) {
        const rows = parseJsonLines(boardTail.text)
        const sliced = rows.slice(-MAX_BOARD_MESSAGES)
        for (const row of sliced) {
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
    }

    const subagentList = [...(this.liveSubagents.get(dshSessionId)?.values() ?? [])].map((sub) => {
      if (sub.conversationId && (!sub.artifacts || sub.artifacts.length === 0)) {
        const diskArtifacts = this.scanConversationArtifacts(sub.conversationId)
        if (diskArtifacts.length > 0) {
          return { ...sub, artifacts: diskArtifacts }
        }
      }
      return sub
    })

    const hasSwarm = members.length > 0 || board.length > 0 || plan !== null
    const hasSubagents = subagentList.length > 0
    const mode: AgyWorkbenchSnapshot['mode'] = hasSwarm && hasSubagents
      ? 'mixed'
      : hasSwarm
        ? 'swarm'
        : hasSubagents
          ? 'subagents'
          : 'idle'

    return {
      sessionId: dshSessionId,
      acpSessionId,
      coordinatorConversationId: hasSwarm ? acpSessionId : null,
      mode,
      swarmTitle,
      plan,
      members,
      board,
      subagents: subagentList,
      updatedAt: Date.now(),
    }
  }

  getTranscript(convId: string, maxEntries = MAX_TRANSCRIPT_ENTRIES): AgyTranscriptEntry[] {
    const convDir = this.findConvDir(convId)
    if (!convDir) return []

    const trPath = join(convDir, '.system_generated', 'logs', 'transcript.jsonl')
    const tail = readTailText(trPath, MAX_TRANSCRIPT_TAIL_BYTES)
    if (!tail) return []

    const rows = parseJsonLines(tail.text)
    const entries: AgyTranscriptEntry[] = []
    const diskArtifacts = this.scanConversationArtifacts(convId)

    let index = 0
    for (const step of rows) {
      const rawType = typeof step.type === 'string' ? step.type : ''
      const ts = (typeof step.timestamp === 'string' || typeof step.timestamp === 'number')
        ? step.timestamp
        : (typeof step.time === 'string' || typeof step.time === 'number')
          ? step.time
          : null

      if (rawType === 'USER_INPUT') {
        const text = typeof step.content === 'string'
          ? step.content
          : typeof step.text === 'string'
            ? step.text
            : typeof step.userInput === 'string'
              ? step.userInput
              : JSON.stringify(step.userInput ?? step.content ?? '')
        entries.push({
          index: index++,
          type: 'user',
          timestamp: ts,
          text,
        })
      } else if (rawType === 'PLANNER_RESPONSE') {
        const thinking = typeof step.thinking === 'string' && step.thinking.trim() ? step.thinking : null
        const content = typeof step.content === 'string' && step.content.trim() ? step.content : null
        if (thinking || content) {
          entries.push({
            index: index++,
            type: 'planner',
            timestamp: ts,
            text: content,
            thinking,
          })
        }
        const calls = Array.isArray(step.tool_calls) ? step.tool_calls : []
        for (const rawTc of calls) {
          if (!rawTc || typeof rawTc !== 'object') continue
          const tc = rawTc as Record<string, unknown>
          entries.push({
            index: index++,
            type: 'tool_call',
            timestamp: ts,
            toolName: typeof tc.name === 'string' ? tc.name : null,
            toolCallId: typeof tc.id === 'string' ? tc.id : null,
            status: typeof step.status === 'string' ? step.status : null,
            args: tc.args,
          })
        }
      } else if (rawType === 'GENERIC') {
        const resultText = typeof step.content === 'string'
          ? step.content
          : typeof step.output === 'string'
            ? step.output
            : null
        entries.push({
          index: index++,
          type: 'tool_result',
          timestamp: ts,
          text: resultText,
          status: typeof step.status === 'string' ? step.status : null,
          toolCallId: typeof step.tool_call_id === 'string' ? step.tool_call_id : null,
          result: step.result ?? step.output ?? step.content,
        })
      } else if (rawType === 'ERROR_MESSAGE') {
        entries.push({
          index: index++,
          type: 'error',
          timestamp: ts,
          text: typeof step.error === 'string' ? step.error : typeof step.message === 'string' ? step.message : 'Error',
        })
      } else {
        const text = typeof step.content === 'string' ? step.content : typeof step.message === 'string' ? step.message : null
        entries.push({
          index: index++,
          type: 'system',
          timestamp: ts,
          text,
        })
      }
    }

    const sliced = entries.slice(-Math.max(1, maxEntries))
    if (diskArtifacts.length > 0 && sliced.length > 0) {
      const last = sliced[sliced.length - 1]!
      sliced[sliced.length - 1] = {
        ...last,
        artifacts: diskArtifacts,
      }
    }
    return sliced
  }

  readArtifactFile(
    convId: string,
    relFile: string,
  ): { readonly buffer: Buffer; readonly mimeType: string; readonly filename: string } | 'forbidden' | null {
    if (!isValidConvId(convId) || !relFile) return 'forbidden'
    if (
      isAbsolute(relFile)
      || relFile.includes('..')
      || relFile.includes('\0')
      || relFile.includes('\\')
      || relFile.includes('%')
    ) {
      return 'forbidden'
    }

    const convDir = this.findConvDir(convId)
    if (!convDir) return null

    const resolvedConvDir = resolvePath(convDir)
    const targetPath = resolvePath(resolvedConvDir, relFile)
    const convPrefix = resolvedConvDir.endsWith(sep) ? resolvedConvDir : resolvedConvDir + sep
    if (!targetPath.startsWith(convPrefix)) {
      return 'forbidden'
    }

    try {
      const realConv = realpathSync(resolvedConvDir)
      const realConvPrefix = realConv.endsWith(sep) ? realConv : realConv + sep
      const realTarget = realpathSync(targetPath)
      if (!realTarget.startsWith(realConvPrefix)) {
        return 'forbidden'
      }
      const st = statSync(realTarget)
      if (!st.isFile() || st.size > MAX_ARTIFACT_BYTES) {
        return null
      }
      const ext = extname(realTarget).toLowerCase()
      const mimeType = MIME_BY_EXT[ext]
      if (!mimeType) {
        return 'forbidden'
      }
      return {
        buffer: readFileSync(realTarget),
        mimeType,
        filename: basename(realTarget),
      }
    } catch {
      return null
    }
  }
}

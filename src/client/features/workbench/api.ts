import {
  API_WORKBENCH_ARTIFACT_PATH,
  API_WORKBENCH_PATH,
  API_WORKBENCH_TRANSCRIPT_PATH,
} from '../../../shared/constants.js'
import type {
  AgyArtifactRef,
  AgySubagentItem,
  AgySwarmBoardMessage,
  AgySwarmMemberSnapshot,
  AgyTranscriptEntry,
  AgyWorkbenchSnapshot,
} from '../../../shared/workbench-contracts.js'

export type WorkbenchTranslate = (key: string) => string

export type WorkbenchStatusTone = 'running' | 'waiting' | 'done' | 'failed' | 'stopped' | 'unknown'

export interface WorkbenchAgentNode {
  readonly key: string
  readonly kind: 'coordinator' | 'subagent' | 'swarm-worker'
  readonly name: string
  readonly title: string
  readonly role: string | null
  readonly model: string | null
  readonly statusTone: WorkbenchStatusTone
  readonly statusRaw: string
  readonly conversationId: string | null
  readonly stepCount: number
  readonly lastActivity: string | null
  readonly error: string | null
  readonly artifacts: readonly AgyArtifactRef[]
  readonly wakeMode: string | null
  readonly waitSince: number | null
  readonly lastReadSeq: number | null
  readonly updatedAt: number | null
}

const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i

export async function fetchWorkbenchSnapshot(
  sessionId: string,
  signal?: AbortSignal,
): Promise<AgyWorkbenchSnapshot> {
  const url = `${API_WORKBENCH_PATH}?sessionId=${encodeURIComponent(sessionId)}`
  const response = await fetch(url, { credentials: 'same-origin', signal })
  if (!response.ok) {
    throw new Error(`Workbench snapshot HTTP ${response.status}`)
  }
  const data = (await response.json()) as AgyWorkbenchSnapshot
  return data
}

export async function fetchWorkbenchTranscript(
  sessionId: string,
  convId: string,
  signal?: AbortSignal,
): Promise<readonly AgyTranscriptEntry[]> {
  // The host binds every transcript read to its owning session.
  const url = `${API_WORKBENCH_TRANSCRIPT_PATH}?sessionId=${encodeURIComponent(sessionId)}&convId=${encodeURIComponent(convId)}`
  const response = await fetch(url, { credentials: 'same-origin', signal })
  if (!response.ok) {
    throw new Error(`Workbench transcript HTTP ${response.status}`)
  }
  const data: unknown = await response.json()
  if (Array.isArray(data)) return data as readonly AgyTranscriptEntry[]
  if (data && typeof data === 'object' && Array.isArray((data as { entries?: unknown }).entries)) {
    return (data as { entries: readonly AgyTranscriptEntry[] }).entries
  }
  return []
}

export function isImageArtifact(artifact: AgyArtifactRef): boolean {
  const mime = artifact.mimeType?.toLowerCase() ?? ''
  if (mime.startsWith('image/')) return true
  const target = artifact.path || artifact.name || artifact.uri || ''
  return IMAGE_EXT_RE.test(target)
}

export function buildWorkbenchArtifactUrl(
  sessionId: string | null | undefined,
  convId: string | null | undefined,
  artifact: AgyArtifactRef,
): string | null {
  const rawUri = artifact.uri?.trim() ?? ''
  if (rawUri.startsWith(API_WORKBENCH_ARTIFACT_PATH)) {
    const trimmedSession = sessionId?.trim() ?? ''
    if (!trimmedSession) return rawUri
    try {
      const parsed = new URL(rawUri, 'http://localhost')
      if (!parsed.searchParams.get('sessionId')?.trim()) {
        parsed.searchParams.set('sessionId', trimmedSession)
      }
      return `${parsed.pathname}${parsed.search}${parsed.hash}`
    } catch {
      return rawUri
    }
  }
  if (
    rawUri.startsWith('/api/')
    || rawUri.startsWith('data:')
    || rawUri.startsWith('http://')
    || rawUri.startsWith('https://')
  ) {
    return rawUri
  }
  if (!convId || !sessionId) return null
  const file = (artifact.path || artifact.name || '').trim()
  if (!file) return null
  return `${API_WORKBENCH_ARTIFACT_PATH}?sessionId=${encodeURIComponent(sessionId)}&convId=${encodeURIComponent(convId)}&file=${encodeURIComponent(file)}`
}

export function normalizeStatusTone(rawStatus: string | null | undefined): WorkbenchStatusTone {
  const s = (rawStatus ?? '').trim().toLowerCase()
  if (s === 'working' || s === 'in_progress' || s === 'running' || s === 'pending') return 'running'
  if (s === 'waiting') return 'waiting'
  if (s === 'completed' || s === 'done' || s === 'finished') return 'done'
  if (s === 'failed' || s === 'error') return 'failed'
  if (s === 'stopped' || s === 'terminated' || s === 'killed' || s === 'cancelled' || s === 'canceled' || s === 'aborted') return 'stopped'
  // A missing or unrecognised peer status is unknown, never "Terminated".
  return 'unknown'
}

export function statusLabelKey(tone: WorkbenchStatusTone): string {
  switch (tone) {
    case 'running':
      return 'workbench.statusRunning'
    case 'waiting':
      return 'workbench.statusWaiting'
    case 'done':
      return 'workbench.statusDone'
    case 'failed':
      return 'workbench.statusFailed'
    case 'stopped':
      return 'workbench.statusStopped'
    case 'unknown':
      return 'workbench.statusUnknown'
  }
}

export function buildAgentNodes(snapshot: AgyWorkbenchSnapshot): readonly WorkbenchAgentNode[] {
  const nodes: WorkbenchAgentNode[] = []
  const byConvId = new Map<string, number>()
  const byName = new Map<string, number>()

  for (const member of snapshot.members) {
    const tone = normalizeStatusTone(member.state)
    const idx = nodes.length
    nodes.push({
      key: member.conversationId ? `conv:${member.conversationId}` : `member:${member.name}`,
      kind: 'swarm-worker',
      name: member.name,
      title: member.role ? `${member.name} · ${member.role}` : member.name,
      role: member.role ?? null,
      model: member.model ?? null,
      statusTone: tone,
      statusRaw: member.state,
      conversationId: member.conversationId ?? null,
      stepCount: member.stepCount ?? 0,
      lastActivity: member.lastActivity ?? null,
      error: member.error ?? null,
      artifacts: [],
      wakeMode: member.wakeMode ?? null,
      waitSince: member.waitSince ?? null,
      lastReadSeq: member.lastReadSeq ?? null,
      updatedAt: member.updatedAt ?? null,
    })
    if (member.conversationId) byConvId.set(member.conversationId, idx)
    byName.set(member.name.toLowerCase(), idx)
  }

  for (const sub of snapshot.subagents) {
    const existingIdx =
      (sub.conversationId ? byConvId.get(sub.conversationId) : undefined)
      ?? byName.get(sub.agentName.toLowerCase())

    if (existingIdx !== undefined) {
      const existing = nodes[existingIdx]!
      const mergedArtifacts = mergeArtifacts(existing.artifacts, sub.artifacts ?? [])
      const tone = existing.statusTone === 'stopped' ? normalizeStatusTone(sub.status) : existing.statusTone
      nodes[existingIdx] = {
        ...existing,
        title: sub.title || existing.title,
        statusTone: tone,
        stepCount: Math.max(existing.stepCount, sub.stepCount ?? 0),
        lastActivity: existing.lastActivity || sub.lastActivity || null,
        error: existing.error || sub.error || null,
        artifacts: mergedArtifacts,
        conversationId: existing.conversationId || sub.conversationId || null,
      }
      continue
    }

    nodes.push({
      key: sub.conversationId ? `conv:${sub.conversationId}` : `sub:${sub.id}`,
      kind: sub.kind === 'swarm-worker' ? 'swarm-worker' : 'subagent',
      name: sub.agentName || sub.title || sub.id,
      title: sub.title || sub.agentName || sub.id,
      role: sub.agentName && sub.title && sub.agentName !== sub.title ? sub.agentName : null,
      model: null,
      statusTone: normalizeStatusTone(sub.status),
      statusRaw: sub.status,
      conversationId: sub.conversationId ?? null,
      stepCount: sub.stepCount ?? 0,
      lastActivity: sub.lastActivity ?? null,
      error: sub.error ?? null,
      artifacts: sub.artifacts ?? [],
      wakeMode: null,
      waitSince: null,
      lastReadSeq: null,
      updatedAt: sub.completedAt ?? sub.startedAt ?? null,
    })
  }

  return nodes
}

function mergeArtifacts(
  a: readonly AgyArtifactRef[],
  b: readonly AgyArtifactRef[],
): readonly AgyArtifactRef[] {
  if (b.length === 0) return a
  if (a.length === 0) return b
  const seen = new Set(a.map((item) => item.id || item.path || item.name))
  const out = [...a]
  for (const item of b) {
    const k = item.id || item.path || item.name
    if (!seen.has(k)) {
      seen.add(k)
      out.push(item)
    }
  }
  return out
}

export function getWorkbenchCounts(snapshot: AgyWorkbenchSnapshot | undefined): {
  readonly total: number
  readonly active: number
  readonly running: number
  readonly waiting: number
} {
  if (!snapshot) return { total: 0, active: 0, running: 0, waiting: 0 }
  const nodes = buildAgentNodes(snapshot)
  let running = 0
  let waiting = 0
  for (const node of nodes) {
    if (node.statusTone === 'running') running += 1
    else if (node.statusTone === 'waiting') waiting += 1
  }
  return {
    total: nodes.length,
    active: running + waiting,
    running,
    waiting,
  }
}

export function formatShortTime(time: string | number | null | undefined): string {
  if (time === null || time === undefined || time === '') return ''
  let date: Date
  if (typeof time === 'number') {
    date = new Date(time < 1e12 ? time * 1000 : time)
  } else {
    const num = Number(time)
    if (!Number.isNaN(num) && /^\d+(\.\d+)?$/.test(time.trim())) {
      date = new Date(num < 1e12 ? num * 1000 : num)
    } else {
      date = new Date(time)
    }
  }
  if (Number.isNaN(date.getTime())) return String(time)
  const hh = String(date.getHours()).padStart(2, '0')
  const mm = String(date.getMinutes()).padStart(2, '0')
  const ss = String(date.getSeconds()).padStart(2, '0')
  return `${hh}:${mm}:${ss}`
}

export function formatMessageTemplate(
  template: string,
  params?: Record<string, string | number>,
): string {
  if (!params) return template
  return template.replace(/\{(\w+)\}/g, (_, key: string) => (
    Object.prototype.hasOwnProperty.call(params, key) ? String(params[key]) : `{${key}}`
  ))
}

export function workbenchSnapshotsEqual(
  left: AgyWorkbenchSnapshot | undefined,
  right: AgyWorkbenchSnapshot | undefined,
): boolean {
  if (left === right) return true
  if (!left || !right) return false
  if (
    left.sessionId !== right.sessionId
    || left.acpSessionId !== right.acpSessionId
    || left.coordinatorConversationId !== right.coordinatorConversationId
    || left.mode !== right.mode
    || left.swarmTitle !== right.swarmTitle
    || left.members.length !== right.members.length
    || left.board.length !== right.board.length
    || left.subagents.length !== right.subagents.length
  ) {
    return false
  }
  return (
    plansEqual(left.plan, right.plan)
    && membersEqual(left.members, right.members)
    && boardEqual(left.board, right.board)
    && subagentsEqual(left.subagents, right.subagents)
  )
}

function plansEqual(
  a: AgyWorkbenchSnapshot['plan'],
  b: AgyWorkbenchSnapshot['plan'],
): boolean {
  if (a === b) return true
  if (!a || !b) return false
  if (a.goal !== b.goal || a.tasks.length !== b.tasks.length) return false
  if ((a.threads?.length ?? 0) !== (b.threads?.length ?? 0)) return false
  for (let i = 0; i < a.tasks.length; i += 1) {
    const t1 = a.tasks[i]!
    const t2 = b.tasks[i]!
    if (t1.id !== t2.id || t1.title !== t2.title || t1.status !== t2.status || t1.owner !== t2.owner) {
      return false
    }
    if (!sameStrings(t1.dependsOn, t2.dependsOn)) return false
  }
  const threadsA = a.threads ?? []
  const threadsB = b.threads ?? []
  for (let i = 0; i < threadsA.length; i += 1) {
    const x = threadsA[i]!
    const y = threadsB[i]!
    if (x.id !== y.id || x.title !== y.title || !sameStrings(x.participants, y.participants)) return false
  }
  return true
}

/** Shallow equality for an optional string list, so same-length replacements differ. */
function sameStrings(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  const left = a ?? []
  const right = b ?? []
  if (left.length !== right.length) return false
  return left.every((value, index) => value === right[index])
}

function membersEqual(
  a: readonly AgySwarmMemberSnapshot[],
  b: readonly AgySwarmMemberSnapshot[],
): boolean {
  for (let i = 0; i < a.length; i += 1) {
    const m1 = a[i]!
    const m2 = b[i]!
    if (
      m1.name !== m2.name
      || m1.conversationId !== m2.conversationId
      || m1.model !== m2.model
      || m1.role !== m2.role
      || m1.state !== m2.state
      || m1.stepCount !== m2.stepCount
      || m1.lastActivity !== m2.lastActivity
      || m1.error !== m2.error
      || m1.lastReadSeq !== m2.lastReadSeq
      || m1.wakeMode !== m2.wakeMode
      || m1.waitSince !== m2.waitSince
      || m1.updatedAt !== m2.updatedAt
    ) {
      return false
    }
  }
  return true
}

function boardEqual(
  a: readonly AgySwarmBoardMessage[],
  b: readonly AgySwarmBoardMessage[],
): boolean {
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i]!
    const y = b[i]!
    if (x.seq !== y.seq || x.agent !== y.agent || x.text !== y.text || x.time !== y.time) {
      return false
    }
    // The board view renders the mention chips, so a reshuffled mention list
    // invalidates the snapshot even at the same message count.
    if (!sameStrings(x.mentions, y.mentions)) return false
  }
  return true
}

function subagentsEqual(
  a: readonly AgySubagentItem[],
  b: readonly AgySubagentItem[],
): boolean {
  for (let i = 0; i < a.length; i += 1) {
    const s1 = a[i]!
    const s2 = b[i]!
    if (
      s1.id !== s2.id
      || s1.kind !== s2.kind
      || s1.agentName !== s2.agentName
      || s1.status !== s2.status
      || s1.title !== s2.title
      || s1.conversationId !== s2.conversationId
      || s1.stepCount !== s2.stepCount
      || s1.lastActivity !== s2.lastActivity
      || s1.error !== s2.error
      || !artifactsEqual(s1.artifacts ?? [], s2.artifacts ?? [])
    ) {
      return false
    }
  }
  return true
}

/** Compare artifacts by rendered fields so a refreshed list with the same
 * length but different entries still invalidates the snapshot. */
function artifactsEqual(
  a: readonly AgyArtifactRef[],
  b: readonly AgyArtifactRef[],
): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i]!
    const y = b[i]!
    if (
      x.id !== y.id
      || x.name !== y.name
      || x.path !== y.path
      || x.uri !== y.uri
      || x.mimeType !== y.mimeType
    ) {
      return false
    }
  }
  return true
}

export function resolveCardBarText(
  node: WorkbenchAgentNode,
  t: (key: string) => string,
): string {
  const activity = node.lastActivity?.trim()
  const stateWord = t(statusLabelKey(node.statusTone))
  if (node.statusTone === 'waiting' || node.statusTone === 'failed') {
    return activity ? `${stateWord} · ${activity}` : stateWord
  }
  return activity || stateWord
}

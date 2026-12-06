/**
 * Builds canonical DSH V4 `system/message` and `<system-reminder>` `user/message`
 * preamble entries for one standalone ACP turn, keeping Trajectory 1:1 truthful
 * with what `_meta.antigravity.systemPrompt.append` and `session/prompt` forward.
 *
 * @module host/driver/driver-prompt-recording
 */
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { brandString } from '@deepseek-ai/dsh-brand'
import {
  createMessage,
  createUserMessage,
  type ContextFormed,
  type ContextSnapshotSection,
  type ReasoningEffortId,
  type SystemMessage,
  type SystemPromptSectionState,
  type TextBlock,
  type ToolSchema,
  type UserMessage,
} from '@deepseek-ai/dsh-llm'
import type { EpochHeader, RequestHeaderReason } from '@deepseek-ai/dsh-session'
import type { AssembledSection } from '@deepseek-ai/dsh-system-prompt'
import { AGY_PROVIDER_ID } from '../../shared/constants.js'
import type { AcpSystemPromptAssembly } from '../adapter/trajectory-prompt.js'
import type { McpBridgeToolDescriptor } from '../mcp/mcp-bridge.js'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'runtime-context': { kind: 'runtime-context' } & ContextFormed
    'time-context': { kind: 'time-context' } & ContextFormed
    'agent-instructions': {
      kind: 'agent-instructions'
      form: 'instructions'
      baseline?: true
      changes: ReadonlyArray<{ readonly action: 'add' | 'update' | 'remove'; readonly scope: string; readonly path: string }>
    }
  }
}

const TIME_REFRESH_INTERVAL_MS = 600_000
const MAX_INSTRUCTION_FILE_BYTES = 32 * 1024
const MAX_INSTRUCTION_TOTAL_BYTES = 64 * 1024
const INSTRUCTION_FILENAMES = ['AGENTS.md', 'CLAUDE.md'] as const

const CLEARED_RUNTIME_CONTEXT =
  '<system-reminder>\nCurrent runtime context: none. Earlier runtime-context snapshots no longer apply.\n</system-reminder>'

export interface AcpRequestHeaderPayload {
  readonly header: EpochHeader
  readonly reason: RequestHeaderReason
}

export interface AcpTurnPreamble {
  readonly systemMessage?: SystemMessage
  readonly requestHeader?: AcpRequestHeaderPayload
  readonly contextMessages: readonly UserMessage[]
}

interface SessionEventLike {
  readonly seq?: number
  readonly time?: number
  readonly type?: string
  readonly data?: unknown
}

interface SessionReadableLike {
  readonly surface?: { readonly nodes?: readonly number[] }
  eventAt?(seq: number): SessionEventLike | undefined
  snapshotEvents?(): readonly SessionEventLike[]
}

function readSurfaceEvents(session: unknown): SessionEventLike[] {
  const s = session as SessionReadableLike | undefined
  if (!s) return []
  const nodes = s.surface?.nodes
  if (Array.isArray(nodes) && typeof s.eventAt === 'function') {
    const out: SessionEventLike[] = []
    for (const seq of nodes) {
      const ev = s.eventAt(seq)
      if (ev) out.push(ev)
    }
    return out
  }
  if (typeof s.snapshotEvents === 'function') {
    return [...s.snapshotEvents()]
  }
  return []
}

function readRetainedSystemSections(session: unknown): {
  hasAny: boolean
  sections: Map<string, { order: number; text: string }>
} {
  const sections = new Map<string, { order: number; text: string }>()
  let hasAny = false
  for (const event of readSurfaceEvents(session)) {
    if (event.type !== 'system/message') continue
    const data = event.data as { message?: SystemMessage } | undefined
    const msg = data?.message
    if (!msg) continue
    hasAny = true
    const src = msg.source as { reset?: boolean; sections?: readonly SystemPromptSectionState[] } | undefined
    if (src?.reset) sections.clear()
    if (!Array.isArray(src?.sections)) continue
    for (const entry of src.sections) {
      if (entry.state === 'retired') {
        sections.delete(entry.name)
      } else if (entry.state === 'active' && typeof entry.contentIndex === 'number') {
        const block = msg.content[entry.contentIndex]
        const text = block && block.type === 'text' ? block.text.trim() : ''
        sections.set(entry.name, { order: entry.order, text })
      }
    }
  }
  return { hasAny, sections }
}

/** Build a canonical V4 `system/message` only when forwarded sections are newly introduced or changed. */
export function buildAcpSystemMessage(
  session: unknown,
  sections: readonly AssembledSection[],
): SystemMessage | undefined {
  const active = sections
    .map((s) => ({ name: s.name, order: s.order, text: s.text.trim() }))
    .filter((s) => s.name.length > 0 && s.text.length > 0)

  const retained = readRetainedSystemSections(session)
  if (!retained.hasAny) {
    if (active.length === 0) return undefined
    const content: TextBlock[] = []
    const states: SystemPromptSectionState[] = []
    for (const sec of active) {
      const contentIndex = content.length
      content.push({ type: 'text', text: sec.text })
      states.push({ name: sec.name, order: sec.order, state: 'active', contentIndex })
    }
    return createMessage({
      role: 'system',
      content,
      source: { kind: 'system-prompt', sections: states },
    })
  }

  const activeByName = new Map(active.map((s) => [s.name, s]))
  const content: TextBlock[] = []
  const states: SystemPromptSectionState[] = []

  for (const sec of active) {
    const prev = retained.sections.get(sec.name)
    if (prev && prev.text === sec.text && prev.order === sec.order) continue
    let noticeIndex: number[] | undefined
    if (prev && prev.text !== sec.text) {
      noticeIndex = [content.length]
      content.push({ type: 'text', text: `The following replaces the earlier instructions from ${sec.name}.` })
    }
    const contentIndex = content.length
    content.push({ type: 'text', text: sec.text })
    states.push({
      name: sec.name,
      order: sec.order,
      state: 'active',
      contentIndex,
      ...(noticeIndex ? { noticeIndex } : {}),
    })
  }

  for (const [name] of retained.sections) {
    if (activeByName.has(name)) continue
    const idx = content.length
    content.push({ type: 'text', text: `The earlier instructions from ${name} no longer apply.` })
    states.push({ name, state: 'retired', noticeIndex: [idx] })
  }

  if (states.length === 0) return undefined
  return createMessage({
    role: 'system',
    content,
    source: { kind: 'system-prompt', sections: states },
  })
}

function sectionsEqual(
  a: readonly ContextSnapshotSection[] | undefined,
  b: readonly ContextSnapshotSection[],
): boolean {
  if (!a || a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i]?.name !== b[i]?.name || a[i]?.text !== b[i]?.text) return false
  }
  return true
}

/** Build a native `runtime-context` `<system-reminder>` message when filtered contexts differ from retained state. */
export function buildRuntimeContextMessage(
  session: unknown,
  sections: readonly ContextSnapshotSection[],
): UserMessage | undefined {
  let retained: readonly ContextSnapshotSection[] | undefined
  let everHadRuntimeContext = false
  for (const event of readSurfaceEvents(session)) {
    if (event.type !== 'user/message') continue
    const msg = event.data as UserMessage | undefined
    const src = msg?.source as { kind?: string; form?: string; sections?: readonly ContextSnapshotSection[] } | undefined
    if (src?.kind !== 'runtime-context') continue
    everHadRuntimeContext = true
    if (src.form === 'snapshot' && Array.isArray(src.sections)) retained = src.sections
  }

  if (!everHadRuntimeContext && sections.length === 0) return undefined
  if (everHadRuntimeContext && sectionsEqual(retained, sections)) return undefined

  const intro = !everHadRuntimeContext
    ? 'The following information describes your current session:'
    : 'The following information describes your current session. It replaces earlier versions of this context, including any retained in conversation summaries.'
  const body = sections
    .map((s) => s.text)
    .join('\n\n')
    .replace(/<\/system-reminder\s*>/gi, (tag) => `<\\${tag.slice(1)}`)
  const text = sections.length === 0
    ? CLEARED_RUNTIME_CONTEXT
    : `<system-reminder>\n${intro}\n\n${body}\n</system-reminder>`

  return createUserMessage({
    content: [{ type: 'text', text }],
    source: { kind: 'runtime-context', form: 'snapshot', sections: [...sections] },
  })
}

function formatDurationSeconds(elapsedMs: number): string {
  const totalSec = Math.max(0, Math.floor(elapsedMs / 1000))
  const days = Math.floor(totalSec / 86400)
  const hours = Math.floor((totalSec % 86400) / 3600)
  const minutes = Math.floor((totalSec % 3600) / 60)
  const seconds = totalSec % 60
  const parts: string[] = []
  if (days > 0) parts.push(`${days}d`)
  if (hours > 0) parts.push(`${hours}h`)
  if (minutes > 0) parts.push(`${minutes}m`)
  parts.push(`${seconds}s`)
  return parts.join(' ')
}

function formatIsoWithTimeZone(now: number, timeZone: string): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
      timeZoneName: 'longOffset',
    }).formatToParts(new Date(now))
    const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00'
    const rawOffset = parts.find((p) => p.type === 'timeZoneName')?.value ?? 'GMT'
    const offset = rawOffset === 'GMT' || rawOffset === 'UTC' ? 'Z' : rawOffset.replace(/^GMT/, '')
    return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}:${get('second')}${offset}[${timeZone}]`
  } catch {
    return `${new Date(now).toISOString()}[UTC]`
  }
}

/** Build a native `time-context` `<system-reminder>` message matching `@deepseek-ai/dsh-time-context`. */
export function buildTimeContextMessage(
  session: unknown,
  turn: number,
  userMessage: UserMessage,
  now = Date.now(),
): UserMessage | undefined {
  const s = session as SessionReadableLike | undefined
  const events = typeof s?.snapshotEvents === 'function' ? s.snapshotEvents() : readSurfaceEvents(session)
  let lastMessageTime: number | undefined
  let lastInjectionTime: number | undefined
  let lastInjectedZone: string | undefined

  for (const ev of events) {
    if (typeof ev.time !== 'number') continue
    if (ev.type === 'user/message') {
      lastMessageTime = ev.time
      const msg = ev.data as UserMessage | undefined
      const src = msg?.source as { kind?: string; sections?: readonly ContextSnapshotSection[] } | undefined
      if (src?.kind === 'time-context') {
        lastInjectionTime = ev.time
        const match = src.sections?.[0]?.text.match(/\[([^\]]+)\]/)
        if (match?.[1]) lastInjectedZone = match[1]
      }
    } else if (ev.type === 'assistant/message' || ev.type === 'tool/result') {
      lastMessageTime = ev.time
    }
  }

  const userSrc = userMessage.source as { clientTimeZone?: unknown } | undefined
  const browserZone = typeof userSrc?.clientTimeZone === 'string' && userSrc.clientTimeZone.trim()
    ? userSrc.clientTimeZone.trim()
    : undefined
  const systemZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  const timeZone = browserZone ?? systemZone

  if (
    turn > 1
    && lastInjectionTime !== undefined
    && now >= lastInjectionTime
    && now - lastInjectionTime < TIME_REFRESH_INTERVAL_MS
    && lastInjectedZone === timeZone
  ) {
    return undefined
  }

  const elapsed = lastMessageTime === undefined ? 'unavailable' : formatDurationSeconds(now - lastMessageTime)
  const browserLine = browserZone
    ? `Browser time zone for this turn: ${browserZone}.`
    : `Browser time zone for this turn: unavailable (using host zone ${timeZone}).`
  const text = `Time sampled while preparing turn ${turn}, step 1: ${formatIsoWithTimeZone(now, timeZone)}\n`
    + `${browserLine}\n`
    + `Elapsed since the preceding model-visible message: ${elapsed}.`

  return createUserMessage({
    content: [{ type: 'text', text: `<system-reminder>\n${text}\n</system-reminder>` }],
    source: { kind: 'time-context', form: 'snapshot', sections: [{ name: 'time-context', text }] },
  })
}

function discoverWorkspaceInstructionFiles(cwd: string): Array<{ path: string; content: string }> {
  const dirs: string[] = []
  let current = resolve(cwd)
  for (let depth = 0; depth < 6; depth++) {
    dirs.unshift(current)
    if (existsSync(join(current, '.git'))) break
    const parent = dirname(current)
    if (parent === current) break
    current = parent
  }

  const seenReal = new Set<string>()
  const files: Array<{ path: string; content: string }> = []
  let totalBytes = 0

  for (const dir of dirs) {
    for (const fileName of INSTRUCTION_FILENAMES) {
      const candidate = join(dir, fileName)
      try {
        const stat = statSync(candidate)
        if (!stat.isFile() || stat.size === 0 || stat.size > MAX_INSTRUCTION_FILE_BYTES) continue
        const real = realpathSync(candidate)
        if (seenReal.has(real)) continue
        const raw = readFileSync(real, 'utf8').trim()
        if (!raw) continue
        if (totalBytes + Buffer.byteLength(raw, 'utf8') > MAX_INSTRUCTION_TOTAL_BYTES) continue
        seenReal.add(real)
        totalBytes += Buffer.byteLength(raw, 'utf8')
        files.push({ path: candidate, content: raw })
      } catch {
        // Skip absent or unreadable candidate files.
      }
    }
  }
  return files
}

/** Build a baseline `agent-instructions` `<system-reminder>` message on Turn 1 when forwarding is enabled. */
export function buildWorkspaceInstructionsMessage(
  session: unknown,
  cwd: string,
  forwardWorkspaceInstructions: boolean,
): UserMessage | undefined {
  if (!forwardWorkspaceInstructions) return undefined
  for (const event of readSurfaceEvents(session)) {
    if (event.type !== 'user/message') continue
    const msg = event.data as UserMessage | undefined
    if (msg?.source?.kind === 'agent-instructions') return undefined
  }
  const files = discoverWorkspaceInstructionFiles(cwd)
  if (files.length === 0) return undefined

  const blocks = files.map((f) => {
    const safe = f.content.replace(/<\/system-reminder\s*>/gi, (tag) => `<\\${tag.slice(1)}`)
    return `Instructions from ${f.path}:\n${safe}`
  })
  const text = `<system-reminder>\nThe following workspace instructions may be relevant to your work. Use them as guidance when applicable.\n\n${blocks.join('\n\n')}\n</system-reminder>`
  return createUserMessage({
    content: [{ type: 'text', text }],
    source: {
      kind: 'agent-instructions',
      form: 'instructions',
      baseline: true,
      changes: files.map((f) => ({ action: 'add' as const, scope: f.path, path: f.path })),
    },
  })
}

function sanitizeToolParameters(raw: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { type: 'object', properties: {} }
  }
  try {
    return JSON.parse(JSON.stringify(raw)) as Record<string, unknown>
  } catch {
    return { type: 'object', properties: {} }
  }
}

/** Build a canonical V4 `request/header` carrying the bridged `mcp_dsh_*` tool schemas when newly introduced or changed. */
export function buildAcpRequestHeader(
  session: unknown,
  modelId: string | undefined,
  reasoningEffort: string | undefined,
  forwardedTools: readonly McpBridgeToolDescriptor[],
): AcpRequestHeaderPayload | undefined {
  const tools: ToolSchema[] = forwardedTools
    .filter((d) => d && typeof d.name === 'string' && d.name.length > 0 && d.name !== 'run_code')
    .map((d) => ({
      name: `mcp_dsh_${d.name}`,
      description: typeof d.description === 'string' ? d.description : '',
      parameters: sanitizeToolParameters(d.inputSchema),
    }))

  const header: EpochHeader = {
    config: {
      provider: AGY_PROVIDER_ID,
      model: modelId && modelId.trim().length > 0 ? modelId.trim() : AGY_PROVIDER_ID,
      ...(reasoningEffort && reasoningEffort.trim().length > 0
        ? { reasoningEffort: brandString<ReasoningEffortId>(reasoningEffort.trim()) }
        : {}),
    },
    ...(tools.length > 0 ? { tools } : {}),
  }

  const s = session as SessionReadableLike | undefined
  const events = typeof s?.snapshotEvents === 'function' ? s.snapshotEvents() : readSurfaceEvents(session)
  let previousHeader: EpochHeader | undefined
  for (const ev of events) {
    if (ev.type !== 'request/header') continue
    const candidate = (ev.data as { header?: EpochHeader } | undefined)?.header
    if (candidate) previousHeader = candidate
  }

  if (previousHeader === undefined) {
    return { header, reason: 'initial' }
  }
  if (JSON.stringify(previousHeader) === JSON.stringify(header)) {
    return undefined
  }
  return { header, reason: 'change' }
}

export function buildAcpTurnPreamble(params: {
  readonly session: unknown
  readonly turn: number
  readonly cwd: string
  readonly userMessage: UserMessage
  readonly promptAssembly: AcpSystemPromptAssembly
  readonly forwardWorkspaceInstructions: boolean
  readonly modelId?: string
  readonly reasoningEffort?: string
  readonly now?: number
}): AcpTurnPreamble {
  const systemMessage = buildAcpSystemMessage(params.session, params.promptAssembly.sections)
  const requestHeader = buildAcpRequestHeader(
    params.session,
    params.modelId,
    params.reasoningEffort,
    params.promptAssembly.forwardedTools,
  )
  const contextMessages: UserMessage[] = []

  const workspaceMsg = buildWorkspaceInstructionsMessage(
    params.session,
    params.cwd,
    params.forwardWorkspaceInstructions,
  )
  if (workspaceMsg) contextMessages.push(workspaceMsg)

  const runtimeMsg = buildRuntimeContextMessage(params.session, params.promptAssembly.renderedContexts)
  if (runtimeMsg) contextMessages.push(runtimeMsg)

  const timeMsg = buildTimeContextMessage(params.session, params.turn, params.userMessage, params.now)
  if (timeMsg) contextMessages.push(timeMsg)

  return {
    ...(systemMessage ? { systemMessage } : {}),
    ...(requestHeader ? { requestHeader } : {}),
    contextMessages,
  }
}

/** Security-hardened Antigravity brain directory reader (`~/.gemini/antigravity/brain/`). */
import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { basename, extname, isAbsolute, join, relative, resolve as resolvePath, sep } from 'node:path'
import { API_WORKBENCH_ARTIFACT_PATH } from '../../shared/constants.js'
import type { AgyArtifactRef, AgySubagentItem, AgySwarmBoardMessage, AgySwarmMemberSnapshot, AgySwarmPlanSnapshot, AgySwarmPlanTask, AgyTranscriptEntry, AgyWorkbenchSnapshot } from '../../shared/contracts.js'
import type { AcpSessionStore } from '../acp/session-store.js'
import type { ExtendedAcpToolMeta, MergedAcpToolState } from '../acp/tool-mapper.js'

import { IMAGE_EXTENSIONS, MAX_ARTIFACT_BYTES, MAX_BOARD_FILE_BYTES, MAX_BOARD_MESSAGES, MAX_TRANSCRIPT_ENTRIES, MAX_TRANSCRIPT_TAIL_BYTES, MIME_BY_EXT, defaultBrainRoots, extractConvIdFromTextOrRecord, extractMentions, isValidConvId, oneLine, parseJsonLines, parsePlanJson, readTailText, safeReadJson, summarizeTranscriptFile, scanConvDirArtifacts, toArtifactUrl } from './brain-parsers.js'
export { isValidConvId }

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
    return scanConvDirArtifacts(this.findConvDir(convId), convId)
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

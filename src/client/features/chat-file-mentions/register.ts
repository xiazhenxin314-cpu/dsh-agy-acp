/**
 * Wraps DSH's optional `chatFileMentions` service so file paths emitted in AGY model
 * output (including `file://` URIs, absolute paths, workspace-relative file paths, and
 * optional `:line` / `#Lline` suffixes) render as native clickable links with file
 * context menus.
 *
 * Follows the exact `DSH-better-sidebar/src/client/chat-mentions.ts` wrapper contract:
 * always forwards `getFileTriggerProps` to the stock provider and restores the original
 * method cleanly on disposal.
 *
 * @module client/features/chat-file-mentions/register
 */

import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { HTMLAttributes } from 'react'

export type FileMentionTriggerProps = Pick<
  HTMLAttributes<HTMLElement>,
  'onContextMenu' | 'onKeyDown' | 'tabIndex'
>

export interface ResolvedFileMention {
  readonly open: () => void
  readonly label: string
  readonly title?: string
  readonly contextMenuProps?: FileMentionTriggerProps
}

export interface MarkdownFileMentionsLike {
  resolve(value: string): ResolvedFileMention | undefined
}

export interface ChatFileMentionsOwner {
  readonly openFile: (path: string) => void
}

export interface ChatFileMentionsService {
  forClosing(
    owner: ChatFileMentionsOwner,
    sessionId: string,
    getFileTriggerProps?: (path: string) => FileMentionTriggerProps,
  ): MarkdownFileMentionsLike | undefined
}

export interface ParsedFileMentionTarget {
  readonly path: string
  readonly line?: number
}

const KNOWN_EXTENSION_RE = /\.[A-Za-z0-9]{1,12}$/
const KNOWN_BASENAMES = new Set([
  'Makefile',
  'Dockerfile',
  'Procfile',
  'LICENSE',
  'README',
  'CHANGELOG',
  'Gemfile',
  'Rakefile',
  'CMakeLists.txt',
  'package.json',
  'tsconfig.json',
])

const LINE_SUFFIX_RE = /^(.*?)(?:#L(\d+)(?:-L?\d+)?|:(\d+)(?::\d+)?)$/u

function stripWrappingPunctuation(raw: string): string {
  return raw.trim().replace(/^['"`(<[]+|[.,;:'"`>)\]]+$/gu, '')
}

function isWindowsWorkspace(cwd: string | undefined): boolean {
  return Boolean(cwd && (/^[A-Za-z]:[\\/]/.test(cwd) || /^\\\\[^\\/]+[\\/][^\\/]+/.test(cwd)))
}

function joinWorkspacePath(cwd: string, rel: string): string {
  const cleanRel = rel.replace(/^\.\//, '')
  const sep = cwd.includes('\\') && !cwd.includes('/') ? '\\' : '/'
  const base = cwd.replace(/[\\/]+$/, '')
  return `${base}${sep}${cleanRel}`
}

/**
 * Parses a candidate file path or `file://` URI from assistant prose.
 * Returns `undefined` for URLs (`http:`, `https:`, etc.), whitespace, or non-file strings.
 */
export function parseAssistantFileMention(
  rawValue: string,
  cwd?: string,
): ParsedFileMentionTarget | undefined {
  const cleaned = stripWrappingPunctuation(rawValue)
  if (!cleaned || cleaned.length > 1024 || /[\s\p{Cc}]/u.test(cleaned)) return undefined

  // Reject non-file URI schemes (http://, https://, mailto:, data:, etc.)
  if (/^[a-z][a-z0-9+.-]*:/i.test(cleaned) && !/^file:/i.test(cleaned) && !/^[A-Za-z]:[\\/]/.test(cleaned)) {
    return undefined
  }

  let candidate = cleaned
  let line: number | undefined

  const lineMatch = LINE_SUFFIX_RE.exec(candidate)
  if (lineMatch && lineMatch[1]) {
    const parsedLine = Number(lineMatch[2] ?? lineMatch[3])
    if (Number.isInteger(parsedLine) && parsedLine >= 1) {
      candidate = lineMatch[1]
      line = parsedLine
    }
  }

  if (/^file:\/\//i.test(candidate)) {
    try {
      const url = new URL(candidate)
      const pathname = decodeURIComponent(url.pathname)
      // file://server/share/a.ts is a UNC path: its authority is part of the
      // path, so it must stay //server/share/a.ts rather than /share/a.ts.
      candidate = url.hostname && url.hostname.toLowerCase() !== 'localhost'
        ? `//${url.hostname}${pathname}`
        : pathname
      if (/^\/[A-Za-z]:\//.test(candidate)) {
        candidate = candidate.slice(1)
      }
    } catch {
      candidate = candidate.replace(/^file:\/\//i, '')
    }
  }

  const winWs = isWindowsWorkspace(cwd)
  const isAbsPosix = candidate.startsWith('/') && (winWs || !candidate.includes('\\'))
  const isAbsWin = /^[A-Za-z]:[\\/]/.test(candidate) || /^\\\\[^\\/]+[\\/][^\\/]+[\\/]/.test(candidate)

  const basename = candidate.split(/[\\/]/).pop() ?? ''
  const looksLikeFile = KNOWN_EXTENSION_RE.test(basename) || KNOWN_BASENAMES.has(basename)

  if (isAbsPosix || isAbsWin) {
    if (!looksLikeFile && !candidate.includes('/')) return undefined
    // Guard against bare "/" or "/foo" prose tokens without extension unless deep path (>= 2 segments)
    const segments = candidate.split(/[\\/]/).filter(Boolean)
    if (!looksLikeFile && segments.length < 2) return undefined
    return line !== undefined ? { path: candidate, line } : { path: candidate }
  }

  // Workspace-relative path: require cwd, explicit file-like extension or known filename,
  // and reject date-like strings (e.g. 2026/12/05) or version numbers (v1.2.3).
  if (!cwd || !looksLikeFile) return undefined
  if (/^\d{4}\/\d{1,2}\/\d{1,2}$/.test(candidate)) return undefined
  if (!candidate.includes('/') && !candidate.includes('\\') && !KNOWN_BASENAMES.has(candidate)) {
    // Allow single filenames only when they have a clear source/doc/config extension (not bare numbers like 1.2)
    if (!/^[A-Za-z0-9_.-]+\.[A-Za-z][A-Za-z0-9]{0,9}$/.test(candidate)) return undefined
  }

  const resolved = joinWorkspacePath(cwd, candidate)
  return line !== undefined ? { path: resolved, line } : { path: resolved }
}

function triggerPropsOf(
  getFileTriggerProps: ((path: string) => FileMentionTriggerProps) | undefined,
  path: string,
): FileMentionTriggerProps | undefined {
  if (!getFileTriggerProps) return undefined
  try {
    return getFileTriggerProps(path)
  } catch {
    return undefined
  }
}

export function createAgyFileMentionsResolver(
  owner: ChatFileMentionsOwner,
  stock: MarkdownFileMentionsLike | undefined,
  cwd: string | undefined,
  isActive: () => boolean = () => true,
  getFileTriggerProps?: (path: string) => FileMentionTriggerProps,
): MarkdownFileMentionsLike {
  return {
    resolve(value: string) {
      try {
        const existing = stock?.resolve(value)
        if (existing !== undefined) return existing
        if (!isActive()) return undefined
        const parsed = parseAssistantFileMention(value, cwd)
        // The plugin adds prose-file resolution only where the stock resolver
        // declined; otherwise its (non-)resolution stays authoritative.
        if (!parsed) return existing
        const contextMenuProps = triggerPropsOf(getFileTriggerProps, parsed.path)
        return {
          open: () => {
            if (!isActive()) return
            if (parsed.line !== undefined) {
              // TurnTailOwnerProps types openFile(path), but ChatView.requestOpenFile
              // (ui-chat/src/client/chat/ChatView.tsx:151-154) forwards an optional
              // OpenFileOptions at runtime; narrow to that one extra argument here.
              const openAtLine = owner.openFile as (path: string, options: { readonly line: number }) => void
              openAtLine(parsed.path, { line: parsed.line })
            } else {
              owner.openFile(parsed.path)
            }
          },
          label: parsed.path,
          title: parsed.line !== undefined ? `${parsed.path}:${parsed.line}` : parsed.path,
          ...(contextMenuProps ? { contextMenuProps } : {}),
        }
      } catch {
        return undefined
      }
    },
  }
}

/**
 * Registers the `chatFileMentions` wrapper on the Cordis client context.
 * Degrades cleanly to a no-op if the host profile does not provide `chatFileMentions`.
 */
export function registerChatFileMentions(ctx: Context): void {
  ctx.inject(['chatFileMentions'], scoped => {
    const service = scoped.get?.('chatFileMentions') as ChatFileMentionsService | undefined
    if (!service || typeof service.forClosing !== 'function') return
    scoped.effect(() => {
      const original = service.forClosing
      let active = true

      const wrapped: ChatFileMentionsService['forClosing'] = (owner, sessionId, getFileTriggerProps) => {
        let stock: MarkdownFileMentionsLike | undefined
        try {
          stock = original.call(service, owner, sessionId, getFileTriggerProps)
          const cwd = active ? ctx.get?.('sessions')?.list.getSnapshot().byId[sessionId as SessionId]?.cwd : undefined
          return createAgyFileMentionsResolver(owner, stock, cwd, () => active, getFileTriggerProps)
        } catch {
          // Preserve any stock resolver already obtained, behind the same render guard.
          return stock && createAgyFileMentionsResolver(owner, stock, undefined, () => false)
        }
      }

      service.forClosing = wrapped
      return () => {
        active = false
        if (service.forClosing === wrapped) service.forClosing = original
      }
    }, 'agy-acp: assistant file mentions')
  })
}

/** Canonical brain-root resolution and descriptor-verified, bounded regular-file reads. */
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync, statSync } from 'node:fs'
import { join, resolve as resolvePath, sep } from 'node:path'

/**
 * `O_NOFOLLOW` refuses a link-shaped final component, `O_NONBLOCK` stops a FIFO from
 * blocking the open, and the post-open `fstatSync` still demands a regular file.
 */
const READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)

/** One checked conversation root: all parsers for a conversation open share this context. */
export interface BrainConversationContext {
  readonly convId: string
  readonly root: string
  readonly dir: string
  /** Directory identity captured when the context was opened; re-checked on every open. */
  readonly dirDev: number
  readonly dirIno: number
}

export function isWithinRoot(root: string, target: string): boolean {
  const prefix = root.endsWith(sep) ? root : root + sep
  return target === root || target.startsWith(prefix)
}

function canonicalDir(dir: string): string | null {
  try {
    const real = realpathSync(dir)
    return lstatSync(real).isDirectory() ? real : null
  } catch {
    return null
  }
}

function isPlainName(name: string): boolean {
  return name.length > 0 && name !== '.' && name !== '..' && !name.includes('\\') && !name.includes('\0')
}

/** Walk one path segment at a time, refusing links anywhere on the way to the target. */
function walkNoFollow(start: string, segments: readonly string[], final: 'dir' | 'file'): string | null {
  let current = start
  for (let i = 0; i < segments.length; i++) {
    const name = segments[i]!
    if (!isPlainName(name)) return null
    const next = join(current, name)
    let st
    try {
      st = lstatSync(next)
    } catch {
      return null
    }
    if (st.isSymbolicLink()) return null
    const last = i === segments.length - 1
    if (last) {
      if (final === 'file' && !st.isFile()) return null
      if (final === 'dir' && !st.isDirectory()) return null
    } else if (!st.isDirectory()) {
      return null
    }
    current = next
  }
  return current
}

/**
 * Resolve one conversation directory under the first configured brain root that
 * actually contains it. The returned `root`/`dir` are canonical (link-free) paths
 * and the directory identity is pinned for later descriptor containment checks.
 */
export function openBrainConversation(
  roots: readonly string[],
  convId: string,
): BrainConversationContext | null {
  if (!convId) return null
  const segments = convId.split('/')
  if (segments.length === 0 || segments.length > 4) return null
  for (const root of roots) {
    const realRoot = canonicalDir(resolvePath(root))
    if (!realRoot) continue
    const dir = walkNoFollow(realRoot, segments, 'dir')
    if (!dir) continue
    const canonical = canonicalDir(dir)
    if (!canonical || canonical !== dir || !isWithinRoot(realRoot, canonical)) continue
    let st
    try {
      st = statSync(canonical)
    } catch {
      continue
    }
    if (!st.isDirectory()) continue
    return { convId, root: realRoot, dir: canonical, dirDev: st.dev, dirIno: st.ino }
  }
  return null
}

/** True while ctx.dir still names the exact directory inode captured at open time. */
export function isConversationDirIntact(ctx: BrainConversationContext): boolean {
  try {
    const st = statSync(ctx.dir)
    return st.isDirectory() && st.dev === ctx.dirDev && st.ino === ctx.dirIno
  } catch {
    return false
  }
}

/** Refused traversal, absent path, and a usable regular file stay distinguishable. */
type EntryResolution =
  | { readonly kind: 'ok'; readonly path: string }
  | { readonly kind: 'missing' }
  | { readonly kind: 'forbidden' }

/** Resolve a relative entry inside a checked conversation, refusing links and `..`. */
function resolveConversationEntryChecked(
  ctx: BrainConversationContext,
  relPath: string,
): EntryResolution {
  if (!relPath || relPath.includes('\0')) return { kind: 'forbidden' }
  const segments = relPath.split('/')
  if (segments.length === 0) return { kind: 'forbidden' }
  let current = ctx.dir
  for (let i = 0; i < segments.length; i++) {
    const name = segments[i]!
    if (!isPlainName(name)) return { kind: 'forbidden' }
    const next = join(current, name)
    let st
    try {
      st = lstatSync(next)
    } catch {
      return { kind: 'missing' }
    }
    if (st.isSymbolicLink()) return { kind: 'forbidden' }
    if (i === segments.length - 1) {
      return st.isFile() && isWithinRoot(ctx.dir, next)
        ? { kind: 'ok', path: next }
        : { kind: 'forbidden' }
    }
    if (!st.isDirectory()) return { kind: 'forbidden' }
    current = next
  }
  return { kind: 'forbidden' }
}

type OpenResult =
  | { readonly kind: 'ok'; readonly fd: number; readonly size: number; readonly mtimeMs: number }
  | { readonly kind: 'missing' }
  | { readonly kind: 'forbidden' }

/**
 * Linux resolves the open descriptor through /proc, so a renamed or re-pointed
 * parent directory cannot smuggle an out-of-root inode past the path checks.
 */
/**
 * Confirm the opened descriptor itself still resolves inside ctx.dir. Linux reads
 * the descriptor target through /proc; elsewhere the re-realpath is compared by
 * exact device/inode so a racy rename cannot substitute another file.
 */
function descriptorStaysInside(
  ctx: BrainConversationContext,
  fd: number,
  dev: number,
  ino: number,
  resolvedPath: string,
): boolean {
  if (process.platform === 'linux') {
    try {
      const linkStat = statSync('/proc/self/fd/' + fd)
      if (linkStat.dev !== dev || linkStat.ino !== ino) return false
      return isWithinRoot(ctx.dir, realpathSync('/proc/self/fd/' + fd))
    } catch {
      return false
    }
  }
  try {
    const realTarget = realpathSync(resolvedPath)
    const targetStat = statSync(realTarget)
    return targetStat.dev === dev && targetStat.ino === ino && isWithinRoot(ctx.dir, realTarget)
  } catch {
    return false
  }
}

/** Open one regular file whose descriptor is verified to live under ctx.dir. */
function openContainedFile(
  ctx: BrainConversationContext,
  relPath: string,
  maxBytes: number,
): OpenResult {
  if (!isConversationDirIntact(ctx)) return { kind: 'forbidden' }
  const resolved = resolveConversationEntryChecked(ctx, relPath)
  if (resolved.kind !== 'ok') return resolved
  let entry
  try {
    entry = lstatSync(resolved.path)
  } catch {
    return { kind: 'missing' }
  }
  if (!entry.isFile() || entry.isSymbolicLink()) return { kind: 'forbidden' }
  if (entry.size > maxBytes) return { kind: 'missing' }
  let fd = -1
  try {
    fd = openSync(resolved.path, READ_FLAGS)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    return { kind: code === 'ENOENT' ? 'missing' : 'forbidden' }
  }
  let keep = false
  try {
    const st = fstatSync(fd)
    if (!st.isFile()) return { kind: 'forbidden' }
    if (st.size > maxBytes) return { kind: 'missing' }
    // Re-check directory identity after the open: a rename race shows up here.
    if (!isConversationDirIntact(ctx)) return { kind: 'forbidden' }
    if (!descriptorStaysInside(ctx, fd, st.dev, st.ino, resolved.path)) return { kind: 'forbidden' }
    keep = true
    return { kind: 'ok', fd, size: st.size, mtimeMs: st.mtimeMs }
  } catch {
    return { kind: 'forbidden' }
  } finally {
    if (!keep) {
      try {
        closeSync(fd)
      } catch {
        // ignore
      }
    }
  }
}

export type ControlledRead =
  | { readonly kind: 'ok'; readonly buffer: Buffer }
  | { readonly kind: 'missing' }
  | { readonly kind: 'forbidden' }

/** Read bounded bytes from a descriptor verified to sit inside ctx.dir. */
export function readConversationBytes(
  ctx: BrainConversationContext,
  relPath: string,
  maxBytes: number,
): ControlledRead {
  const opened = openContainedFile(ctx, relPath, maxBytes)
  if (opened.kind !== 'ok') return opened
  try {
    const buffer = Buffer.allocUnsafe(opened.size)
    let offset = 0
    while (offset < opened.size) {
      const n = readSync(opened.fd, buffer, offset, opened.size - offset, offset)
      if (n <= 0) break
      offset += n
    }
    if (offset !== opened.size) return { kind: 'forbidden' }
    return { kind: 'ok', buffer }
  } catch {
    return { kind: 'forbidden' }
  } finally {
    try {
      closeSync(opened.fd)
    } catch {
      // ignore
    }
  }
}

export type ControlledTail =
  | { readonly kind: 'ok'; readonly text: string; readonly truncated: boolean; readonly mtimeMs: number }
  | { readonly kind: 'missing' }
  | { readonly kind: 'forbidden' }

/** Read a bounded tail from a descriptor verified to sit inside ctx.dir. */
export function readConversationTailBytes(
  ctx: BrainConversationContext,
  relPath: string,
  maxBytes: number,
): ControlledTail {
  // Only the read window is bounded: a long transcript or board is still tailed.
  const opened = openContainedFile(ctx, relPath, Number.MAX_SAFE_INTEGER)
  if (opened.kind !== 'ok') return opened
  try {
    if (opened.size === 0) {
      return { kind: 'ok', text: '', truncated: false, mtimeMs: opened.mtimeMs }
    }
    const toRead = Math.min(opened.size, maxBytes)
    const start = opened.size - toRead
    const buffer = Buffer.allocUnsafe(toRead)
    let offset = 0
    while (offset < toRead) {
      const n = readSync(opened.fd, buffer, offset, toRead - offset, start + offset)
      if (n <= 0) break
      offset += n
    }
    if (offset !== toRead) return { kind: 'forbidden' }
    let text = buffer.subarray(0, offset).toString('utf8')
    const truncated = start > 0
    if (truncated) {
      const firstNl = text.indexOf('\n')
      text = firstNl >= 0 ? text.slice(firstNl + 1) : ''
    }
    return { kind: 'ok', text, truncated, mtimeMs: opened.mtimeMs }
  } catch {
    return { kind: 'forbidden' }
  } finally {
    try {
      closeSync(opened.fd)
    } catch {
      // ignore
    }
  }
}

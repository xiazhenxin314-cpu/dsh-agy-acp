import { PREVIEW_LIMIT } from './presentation.js'

const MAX_LINES = 160
type DiffLine = { kind: 'same' | 'removed' | 'added'; text: string }

/** Bounded line diff for the transcript, not a patch builder. */
export function diffPreview(oldText: string | null, newText: string) {
  const original = oldText ?? ''
  if (original === newText) return { lines: [], truncated: false }
  const offset = changeWindow(original, newText)
  const before = previewLines(original, offset)
  const after = previewLines(newText, offset)
  const a = before.lines
  const b = after.lines
  const width = b.length + 1
  const lengths = new Uint16Array((a.length + 1) * width)
  const at = (i: number, j: number) => lengths[i * width + j] ?? 0
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lengths[i * width + j] = a[i] === b[j] ? 1 + at(i + 1, j + 1) : Math.max(at(i + 1, j), at(i, j + 1))
    }
  }
  const rows: DiffLine[] = []
  let i = 0
  let j = 0
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      rows.push({ kind: 'same', text: a[i++]! }); j++
    } else if (i < a.length && (j === b.length || at(i + 1, j) >= at(i, j + 1))) {
      rows.push({ kind: 'removed', text: a[i++]! })
    } else {
      rows.push({ kind: 'added', text: b[j++]! })
    }
  }
  const changed = new Set<number>()
  rows.forEach(({ kind }, n) => {
    if (kind !== 'same') for (let k = Math.max(0, n - 2); k <= n + 2; k++) changed.add(k)
  })
  const lines = changed.size === 0 ? [] : rows.flatMap((row, n): (DiffLine | null)[] => changed.has(n) ? [row]
    : (changed.has(n - 1) || n === 0) ? [null] : [])
  if (offset > 0 && lines.length && lines[0] !== null) lines.unshift(null)
  return { lines, truncated: before.truncated || after.truncated }
}

/** Skip unchanged leading lines, keeping two lines before the first edit. */
function changeWindow(before: string, after: string) {
  let offset = 0
  const end = Math.min(before.length, after.length)
  while (offset < end && before.charCodeAt(offset) === after.charCodeAt(offset)) offset++
  for (let line = 0; line < 3; line++) {
    if (offset <= 0) return 0
    offset = before.lastIndexOf('\n', offset - 1)
  }
  return offset + 1
}

function previewLines(text: string, offset: number) {
  const end = offset + PREVIEW_LIMIT
  const lines = text ? text.slice(offset, end).split(/\r?\n/u, MAX_LINES + 1) : []
  return { lines: lines.slice(0, MAX_LINES), truncated: text.length > end || lines.length > MAX_LINES }
}

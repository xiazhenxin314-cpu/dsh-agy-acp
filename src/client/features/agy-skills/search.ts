/**
 * Multilingual-safe ASCII/Unicode name matcher for AGY slash skill candidates.
 * Matches whitespace-separated terms against command names using prefix > substring > word-start subsequence tiers.
 *
 * @module client/features/agy-skills/search
 */
import type { AgyAvailableCommand } from '../../../shared/contracts.js'

function wordStartIndices(name: string): number[] {
  const starts: number[] = []
  for (let i = 0; i < name.length; i += 1) {
    if (i === 0) {
      starts.push(0)
      continue
    }
    const prev = name[i - 1]!
    const ch = name[i]!
    const prevIsWord = /[a-z0-9]/i.test(prev)
    const currIsWord = /[a-z0-9]/i.test(ch)
    if (!prevIsWord && currIsWord) starts.push(i)
    else if (/[a-z]/.test(prev) && /[A-Z]/.test(ch)) starts.push(i)
  }
  return starts
}

function matchWordStartSubsequence(folded: string, starts: readonly number[], term: string): number {
  const startSet = new Set(starts)
  let best = 0
  for (const start of starts) {
    let ti = 0
    let wordHits = 0
    for (let i = start; i < folded.length && ti < term.length; i += 1) {
      if (folded[i] === term[ti]) {
        if (startSet.has(i)) wordHits += 1
        ti += 1
      }
    }
    if (ti === term.length) {
      const score = 2 + (start === 0 ? 0.5 : 0) + (wordHits / term.length) * 0.4
      if (score > best) best = score
    }
  }
  return best
}

function scoreTerm(foldedName: string, starts: readonly number[], term: string): number {
  if (foldedName.startsWith(term)) return 4
  if (foldedName.includes(term)) return 3
  return matchWordStartSubsequence(foldedName, starts, term)
}

export function filterAgySkillNames(
  commands: readonly AgyAvailableCommand[],
  query: string,
): readonly AgyAvailableCommand[] {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (terms.length === 0) return commands

  const scored: { readonly item: AgyAvailableCommand; readonly score: number; readonly index: number }[] = []
  for (let index = 0; index < commands.length; index += 1) {
    const item = commands[index]!
    const folded = item.name.toLowerCase()
    const starts = wordStartIndices(item.name)
    let total = 0
    let matchedAll = true
    for (const term of terms) {
      const s = scoreTerm(folded, starts, term)
      if (s === 0) {
        matchedAll = false
        break
      }
      total += s
    }
    if (matchedAll) scored.push({ item, score: total, index })
  }

  scored.sort((a, b) => (b.score - a.score) || (a.index - b.index))
  return scored.map((entry) => entry.item)
}

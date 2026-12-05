#!/usr/bin/env node
/**
 * Deterministic repository invariant checks (coding-guidelines, dsh-plugin-standard,
 * context/trajectory bottom lines, and client performance guards).
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const ROOT = process.cwd()
const errors = []

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.git' || name === 'lib' || name === 'refer') continue
    const full = join(dir, name)
    const st = statSync(full)
    if (st.isDirectory()) walk(full, out)
    else out.push(full)
  }
  return out
}

const srcFiles = walk(join(ROOT, 'src')).filter((f) => f.endsWith('.ts') || f.endsWith('.tsx'))

// 1. File size limits: src/** <= 500 LOC (unless @oversize-reason:), src/client/slots/** <= 80 LOC
for (const file of srcFiles) {
  const rel = relative(ROOT, file)
  const text = readFileSync(file, 'utf8')
  const lineCount = text.split('\n').length
  if (rel.startsWith('src/client/slots/') && lineCount > 80) {
    errors.push(`[SLOT-SIZE] ${rel} is ${lineCount} lines (limit <= 80 for thin slot adapters)`)
  }
  if (lineCount > 500 && !text.includes('@oversize-reason:')) {
    errors.push(`[FILE-SIZE] ${rel} is ${lineCount} lines (limit <= 500 without @oversize-reason:)`)
  }
}

// 2. Context & Trajectory bottom line: never call suppressRuntimeContext() or unconditionally drop time-context
for (const file of srcFiles) {
  const rel = relative(ROOT, file)
  if (!rel.startsWith('src/host/adapter/')) continue
  const rawText = readFileSync(file, 'utf8')
  const codeOnly = rawText.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
  if (codeOnly.includes('suppressRuntimeContext(')) {
    errors.push(`[CONTEXT-BOTTOM-LINE] ${rel} calls suppressRuntimeContext(); filter contexts by name instead`)
  }
  if (/(?:STRIP|DROPPED)[\s\S]{0,160}['"]time-context['"]/.test(codeOnly)) {
    errors.push(`[CONTEXT-BOTTOM-LINE] ${rel} strips time-context unconditionally`)
  }
}

// 3. Performance guard: no synchronous document.body MutationObserver in overflow-sync
const overflowFile = join(ROOT, 'src/client/features/sidebar-sessions/overflow-sync.ts')
const overflowText = readFileSync(overflowFile, 'utf8')
if (/observer\.observe\(\s*document\.body\b/.test(overflowText)) {
  errors.push('[PERF-GUARD] overflow-sync.ts must not unconditionally observe document.body directly')
}

// 4. Portability guard: no hardcoded /home/ paths in package.json
const pkgText = readFileSync(join(ROOT, 'package.json'), 'utf8')
if (pkgText.includes('/home/')) {
  errors.push('[PORTABILITY] package.json contains a hardcoded /home/ absolute path')
}

if (errors.length > 0) {
  console.error(`Invariant check FAILED (${errors.length} error(s)):`)
  for (const err of errors) console.error(`  - ${err}`)
  process.exit(1)
}
console.log(`Invariant check PASSED (${srcFiles.length} src files verified, 0 errors).`)

#!/usr/bin/env node
/**
 * Deterministic repository invariants. Each rule replaces prose that spec/00-04
 * used to carry: file budgets, context bottom lines, client observer hygiene,
 * manifest coherence, and the v3 safety bottom lines (durable engine records,
 * DSH tool pipeline, owner-only routes, one-shot grants, cancel receipts).
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const ROOT = process.cwd()
const errors = []

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.git' || name === 'lib' || name === 'refer') continue
    const full = join(dir, name)
    if (statSync(full).isDirectory()) walk(full, out)
    else out.push(full)
  }
  return out
}

const read = (file) => readFileSync(file, 'utf8')
const rel = (file) => relative(ROOT, file)
const codeOnly = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
const exactLines = (text) => text.length === 0 ? 0 : text.split('\n').length - (text.endsWith('\n') ? 1 : 0)

const srcFiles = walk(join(ROOT, 'src')).filter((f) => f.endsWith('.ts') || f.endsWith('.tsx'))
const srcText = new Map(srcFiles.map((f) => [rel(f), read(f)]))

// 1. File budgets: exact physical lines; the oversize waiver token is retired.
for (const [file, text] of srcText) {
  const lines = exactLines(text)
  if (file.startsWith('src/client/slots/') && lines > 80) errors.push(`[SLOT-SIZE] ${file} is ${lines} lines (limit <= 80 for thin slot adapters)`)
  if (lines > 500) errors.push(`[FILE-SIZE] ${file} is ${lines} lines (limit <= 500)`)
  if (text.includes('@oversize-reason:')) errors.push(`[NO-WAIVER] ${file} uses @oversize-reason:; split by responsibility instead`)
}

// 2. Context bottom line across the whole host, not only adapter/.
for (const [file, text] of srcText) {
  if (!file.startsWith('src/host/')) continue
  const code = codeOnly(text)
  if (code.includes('suppressRuntimeContext(')) errors.push(`[CONTEXT-BOTTOM-LINE] ${file} calls suppressRuntimeContext(); filter contexts by name instead`)
  if (/(?:STRIP|DROPPED)[\s\S]{0,160}['"]time-context['"]/.test(code)) errors.push(`[CONTEXT-BOTTOM-LINE] ${file} strips time-context unconditionally`)
  if (/['"](?:sandboxPolicy|approvalPolicy)['"]/.test(code)) errors.push(`[CONTEXT-NAME] ${file} matches retired context names; DSH registers 'sandbox:policy' and 'approval:policy'`)
}

// 3. Client observer hygiene: a MutationObserver file never references document.body (alias-proof).
for (const [file, text] of srcText) {
  if (!file.startsWith('src/client/')) continue
  const code = codeOnly(text)
  if (code.includes('new MutationObserver') && (code.includes('document.body') || (code.includes('document.documentElement') && code.includes('characterData: true')))) errors.push(`[PERF-GUARD] ${file} constructs a MutationObserver on document.body/documentElement; observe the nearest scoped container instead`)
}

// 4. Portability: package.json must not embed a machine-specific absolute path.
const pkgText = read(join(ROOT, 'package.json'))
if (pkgText.includes('/home/')) errors.push('[PORTABILITY] package.json contains a hardcoded /home/ absolute path')

// 5. Manifest coherence: every patch row resolves to an export; every subpath ships icon + en/zh locale.
const pkg = JSON.parse(pkgText)
const exportsMap = pkg.exports ?? {}
const PKG_NAME = pkg.name
for (const match of read(join(ROOT, 'cordis.patch.yml')).matchAll(/name:\s*'([^']+)'/g)) {
  const target = match[1]
  if (!target.startsWith(PKG_NAME)) continue
  const sub = target.slice(PKG_NAME.length)
  const exportKey = sub === '' ? '.' : `.${sub}`
  if (!(exportKey in exportsMap)) errors.push(`[MANIFEST] cordis.patch.yml row ${target} has no package.json export`)
  if (sub === '') continue
  const name = sub.slice(1)
  for (const asset of [`assets/${name}-icon.svg`, `locale/${name}/en.json`, `locale/${name}/zh.json`]) {
    if (!existsSync(join(ROOT, asset))) errors.push(`[MANIFEST] ${asset} is declared by exports but missing`)
  }
}

// 6. v3 safety bottom lines (P0-01/05/06/08/09): executable form of the spec/01 rules.
for (const [file, text] of srcText) {
  const code = codeOnly(text)
  if (/\.append\(\s*(?:AGY_ENGINE_EVENT_TYPE|['"]agy-acp\/engine['"])/.test(code)) errors.push(`[ENGINE-RECORD] ${file} appends the engine marker through Session.append; only publishEngineHint (appendPluginRecord) may write it`)
  if (file.startsWith('src/host/driver/') && /cancelled:\s*true/.test(code)) errors.push(`[CANCEL-RECEIPT] ${file} returns { cancelled: true }; the DSH contract is { accepted: true }`)
  if ((file === 'src/host/tools/mcp-catalog.ts' || file === 'src/host/bridge/execution-pipeline.ts') && /\b(?:tool|definition|def)\.execute\(/.test(code)) errors.push(`[TOOL-PIPELINE] ${file} calls a tool body directly; go through ctx.tools.execute`)
  if (file.startsWith('src/host/routes/') && file !== 'src/host/routes/helpers.ts' && !code.includes('isOwnerPeer(')) errors.push(`[ROUTE-OWNER] ${file} must admit only the owner peer`)
  if (file === 'src/host/approval/permission-bridge.ts' && /['"]allow_always['"]/.test(code)) errors.push(`[ONE-SHOT-GRANT] ${file} may widen a grant; only allow_once is permitted`)
}

// 7. Structural lessons encoded as deterministic gates (pstack: Encode Lessons in Structure).
const SYNC_FS_RE = /\b(?:readFileSync|statSync|lstatSync|fstatSync|openSync|closeSync|readSync|readdirSync|realpathSync|existsSync)\b/
for (const [file, text] of srcText) {
  if (!file.startsWith('src/host/workbench/')) continue
  const match = SYNC_FS_RE.exec(codeOnly(text))
  if (match) errors.push(`[NO-SYNC-WORKBENCH] ${file} calls synchronous fs I/O (${match[0]}); use async node:fs/promises instead`)
}

const agentLinkText = srcText.get('src/host/acp/agent-link.ts')
if (agentLinkText !== undefined) {
  const code = codeOnly(agentLinkText)
  for (const match of code.matchAll(/\bcancellationSignal\b/g)) {
    const idx = match.index ?? 0
    const window = code.slice(Math.max(0, idx - 60), idx + 120)
    if (!/\bstopWaitingOnCancel\s*:\s*true\b/.test(window)) {
      errors.push('[ACP-CANCEL-STOP-WAITING] src/host/acp/agent-link.ts passes cancellationSignal without stopWaitingOnCancel: true')
      break
    }
  }
}

if (errors.length > 0) {
  console.error(`Invariant check FAILED (${errors.length} error(s)):`)
  for (const err of errors) console.error(`  - ${err}`)
  process.exit(1)
}
console.log(`Invariant check PASSED (${srcFiles.length} src files verified, 0 errors).`)
import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { extractCatalogFromConfigOptions, type ObservedModelEffort } from '../../lib/host/acp/agent-link-helpers.js'
import { AgyProcessPool } from '../../lib/host/acp/process-pool.js'
import { Config } from '../../lib/host/config.js'
import { readSharedConfigFields } from '../../lib/host/routes/helpers.js'

const FAKE_MULTI_MODEL_AGENT = `#!/usr/bin/env node
const fs = require('node:fs')
const readline = require('node:readline')
const log = (m) => { try { fs.appendFileSync(process.env.ACP_CATALOG_LOG, m + '\\n') } catch {} }
const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\\n')

const MODEL_OPTIONS = [
  { value: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen' },
  { value: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
  { value: 'gemini-pro-orchestrator', name: 'Orchestrator (Carbon)' },
  { value: 'broken-probe-model', name: 'Broken Probe Model' },
]

const EFFORTS = {
  'gemini-4-hydrogen': {
    id: 'thought_level',
    category: 'thought_level',
    type: 'select',
    name: 'Thought Level',
    currentValue: 'high',
    options: [
      { value: 'low', name: 'Low' },
      { value: 'medium', name: 'Medium' },
      { value: 'high', name: 'High' },
      { value: 'xhigh', name: 'Extra' },
    ],
  },
  'claude-opus-5-5': {
    id: 'thought_level',
    category: 'thought_level',
    type: 'select',
    name: 'Thought Level',
    currentValue: 'high',
    options: [
      { value: 'low', name: 'Low' },
      { value: 'medium', name: 'Medium' },
      { value: 'high', name: 'High' },
    ],
  },
  'gemini-pro-orchestrator': null,
}

function configFor(modelId) {
  const opts = [
    {
      id: 'model',
      category: 'model',
      type: 'select',
      name: 'Model',
      currentValue: modelId,
      options: MODEL_OPTIONS,
    },
  ]
  if (EFFORTS[modelId]) opts.push(EFFORTS[modelId])
  return opts
}

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let msg
  try { msg = JSON.parse(line) } catch { return }
  log(msg.method + (msg.params && msg.params.value ? ':' + msg.params.value : ''))
  if (msg.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true, sessionCapabilities: { close: {} } },
      },
    })
  } else if (msg.method === 'session/new') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: { sessionId: 'disc-1', configOptions: configFor('gemini-4-hydrogen') },
    })
  } else if (msg.method === 'session/set_config_option') {
    const val = msg.params.value
    if (val === 'broken-probe-model') {
      send({ jsonrpc: '2.0', id: msg.id, error: { code: -32602, message: 'model unavailable' } })
    } else {
      send({ jsonrpc: '2.0', id: msg.id, result: { configOptions: configFor(val) } })
    }
  } else if (msg.method === 'session/close') {
    send({ jsonrpc: '2.0', id: msg.id, result: {} })
  }
})
process.stdin.on('end', () => process.exit(0))
`

test('extractCatalogFromConfigOptions isolates thought_level to the active model and preserves per-model cache', () => {
  const knownEfforts = new Map<string, ObservedModelEffort>()
  const modelOptions = [
    { value: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen' },
    { value: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
    { value: 'gemini-pro-orchestrator', name: 'Orchestrator (Carbon)' },
  ]

  // 1. Initial snapshot with Hydrogen active must NOT stamp Hydrogen's xhigh onto Claude or Orchestrator.
  const snap1 = extractCatalogFromConfigOptions(
    [
      { id: 'model', category: 'model', type: 'select', name: 'Model', currentValue: 'gemini-4-hydrogen', options: modelOptions },
      {
        id: 'thought_level', category: 'thought_level', type: 'select', name: 'Thought', currentValue: 'high',
        options: [
          { value: 'low', name: 'Low' },
          { value: 'medium', name: 'Medium' },
          { value: 'high', name: 'High' },
          { value: 'xhigh', name: 'Extra' },
        ],
      },
    ],
    undefined,
    knownEfforts,
  )
  assert.deepEqual(snap1.models.find((m) => m.id === 'gemini-4-hydrogen')?.efforts.map((e) => e.id), ['low', 'medium', 'high', 'xhigh'])
  assert.deepEqual(snap1.models.find((m) => m.id === 'claude-opus-5-5')?.efforts, [])
  assert.deepEqual(snap1.models.find((m) => m.id === 'gemini-pro-orchestrator')?.efforts, [])

  // 2. Probing Claude records its 3 efforts without altering Hydrogen's 4 cached efforts.
  const snap2 = extractCatalogFromConfigOptions(
    [
      { id: 'model', category: 'model', type: 'select', name: 'Model', currentValue: 'claude-opus-5-5', options: modelOptions },
      {
        id: 'thought_level', category: 'thought_level', type: 'select', name: 'Thought', currentValue: 'medium',
        options: [{ value: 'low', name: 'Low' }, { value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }],
      },
    ],
    undefined,
    knownEfforts,
  )
  assert.deepEqual(snap2.models.find((m) => m.id === 'gemini-4-hydrogen')?.efforts.map((e) => e.id), ['low', 'medium', 'high', 'xhigh'])
  assert.deepEqual(snap2.models.find((m) => m.id === 'claude-opus-5-5')?.efforts.map((e) => e.id), ['low', 'medium', 'high'])
  assert.equal(snap2.models.find((m) => m.id === 'claude-opus-5-5')?.defaultEffort, 'medium')

  // 3. Probing Orchestrator (no thought_level) records 0 efforts for Orchestrator while keeping Hydrogen/Claude intact.
  const snap3 = extractCatalogFromConfigOptions(
    [{ id: 'model', category: 'model', type: 'select', name: 'Model', currentValue: 'gemini-pro-orchestrator', options: modelOptions }],
    undefined,
    knownEfforts,
  )
  assert.deepEqual(snap3.models.find((m) => m.id === 'gemini-4-hydrogen')?.efforts.map((e) => e.id), ['low', 'medium', 'high', 'xhigh'])
  assert.deepEqual(snap3.models.find((m) => m.id === 'claude-opus-5-5')?.efforts.map((e) => e.id), ['low', 'medium', 'high'])
  assert.deepEqual(snap3.models.find((m) => m.id === 'gemini-pro-orchestrator')?.efforts, [])
  assert.equal(snap3.models.find((m) => m.id === 'gemini-pro-orchestrator')?.defaultEffort, undefined)
})

test('AgyProcessPool.discoverModels probes real per-model thought_level, tolerates errors, preserves thoughtOptionId, and closes discovery session', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-catalog-efforts-'))
  const bin = join(dir, 'fake-agy')
  const log = join(dir, 'frames.log')
  writeFileSync(bin, FAKE_MULTI_MODEL_AGENT)
  chmodSync(bin, 0o755)
  writeFileSync(log, '')
  const prevLog = process.env.ACP_CATALOG_LOG
  process.env.ACP_CATALOG_LOG = log

  const pool = new AgyProcessPool({ logger: { debug() {}, warn() {} } } as never, () => bin, () => {})
  try {
    const models = await pool.discoverModels('/work')
    assert.deepEqual(models.find((m) => m.id === 'gemini-4-hydrogen')?.efforts.map((e) => e.id), ['low', 'medium', 'high', 'xhigh'])
    assert.deepEqual(models.find((m) => m.id === 'claude-opus-5-5')?.efforts.map((e) => e.id), ['low', 'medium', 'high'])
    assert.deepEqual(models.find((m) => m.id === 'gemini-pro-orchestrator')?.efforts, [])
    assert.deepEqual(models.find((m) => m.id === 'broken-probe-model')?.efforts, [])

    // thoughtOptionId must stay preserved even after probing a 0-effort Orchestrator model.
    assert.equal(pool.getCachedCatalogState()?.thoughtOptionId, 'thought_level')

    const frames = readFileSync(log, 'utf8').split('\n').filter(Boolean)
    assert.equal(frames.includes('session/set_config_option:gemini-4-hydrogen'), false, 'default model already observed from session/new')
    assert.equal(frames.includes('session/set_config_option:claude-opus-5-5'), true)
    assert.equal(frames.includes('session/set_config_option:gemini-pro-orchestrator'), true)
    assert.equal(frames.includes('session/set_config_option:broken-probe-model'), true)
    assert.equal(frames.at(-1), 'session/close')

    // Second discoverModels call reuses the probed link catalog without spawning another discovery session.
    const beforeCount = frames.length
    const cached = await pool.discoverModels('/work')
    assert.equal(cached.length, 4)
    assert.equal(readFileSync(log, 'utf8').split('\n').filter(Boolean).length, beforeCount)
  } finally {
    await pool.dispose()
    if (prevLog === undefined) delete process.env.ACP_CATALOG_LOG
    else process.env.ACP_CATALOG_LOG = prevLog
    rmSync(dir, { recursive: true, force: true })
  }
})

test('T6: filterSidebarByEngine defaults to false in Config schema and route helpers (unified user workspaces)', () => {
  const defaults = Config({} as never) as unknown as { filterSidebarByEngine?: { get?: () => boolean } | boolean }
  const raw = typeof defaults.filterSidebarByEngine === 'boolean'
    ? defaults.filterSidebarByEngine
    : defaults.filterSidebarByEngine?.get?.()
  assert.equal(raw, false)

  const shared = readSharedConfigFields({ config: {} } as never)
  assert.equal(shared.filterSidebarByEngine, false)
})

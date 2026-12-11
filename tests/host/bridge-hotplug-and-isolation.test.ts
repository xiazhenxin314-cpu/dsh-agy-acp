/**
 * Acceptance tests for `@xiaoxia/dsh-agy-acp/bridge`:
 * 1. Third-party hotplug zero-crash (tools disappear/reappear dynamically).
 * 2. Single-adapter fault isolation via AdapterSupervisor.
 * 3. Per-`$DSH_HOME` context isolation, single-`.md` validation, and unified `order` sorting.
 * 4. Strict PTC preset exclusion, non-PTC preset tool enumeration, and owner-only bridge HTTP routes.
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { apply as applyBridge } from '../../lib/host/bridge.js'
import { getActiveBridgeRuntime } from '../../lib/host/bridge-host.js'
import { AdapterSupervisor, type ThirdPartyBridgeAdapter } from '../../lib/host/bridge/adapter-contract.js'
import { createBuiltinBridgeAdapters } from '../../lib/host/bridge/adapters/index.js'
import { BridgeConfigStore } from '../../lib/host/bridge/config-store.js'
import { composeBridgeContext } from '../../lib/host/bridge/context-composer.js'
import { discoverToolsForSettings } from '../../lib/host/bridge/tool-discovery.js'
import { registerBridgeWebRoutes } from '../../lib/host/routes/bridge-api.js'
import { createDefaultBridgeConfig, type BridgeConfigV1 } from '../../lib/shared/bridge-contracts.js'

function makeFakeTool(name: string, description = `Tool ${name}`) {
  return {
    name,
    description,
    parameters: { type: 'object', properties: {} },
    async execute() {
      return 'ok'
    },
  }
}

describe('@xiaoxia/dsh-agy-acp/bridge hotplug, fault isolation, $DSH_HOME isolation, and PTC filtering', () => {
  it('survives dynamic third-party hotplug (tools vanish and reappear) without stale descriptors or crashes', async (t) => {
    let liveTools = [
      makeFakeTool('memory_recall'),
      makeFakeTool('generate_image'),
      makeFakeTool('present'),
    ]
    const cleanups: Array<() => void> = []
    const ctx: any = {
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      effect(fn: () => (() => void) | void) {
        const d = fn()
        if (typeof d === 'function') cleanups.push(d)
        return () => d?.()
      },
      on: () => () => {},
      tools: {
        getAll: () => liveTools,
        get: (name: string) => liveTools.find((tool) => tool.name === name),
        execute: async () => ({ results: [{ result: { isError: false, content: [{ type: 'text', text: 'ok' }] } }] }),
      },
    }
    applyBridge(ctx)
    t.after(() => cleanups.splice(0).reverse().forEach((c) => c()))

    const bridge = getActiveBridgeRuntime()!
    const agent: any = { id: 'hotplug-agent', session: { id: 'hotplug-agent', header: { cwd: '/tmp' } }, ctx: { tools: ctx.tools } }

    assert.deepEqual(
      bridge.describeTools(agent, 'hotplug-agent').map((d) => d.name).sort(),
      ['generate_image', 'memory_recall', 'present'],
    )

    // Unplug dsh-image-gen and dsh-soul-memory mid-flight
    liveTools = [makeFakeTool('present')]
    assert.deepEqual(bridge.describeTools(agent, 'hotplug-agent').map((d) => d.name), ['present'])
    const missingCall = await bridge.callTool('hotplug-agent', agent, 'generate_image', {}, new AbortController().signal)
    assert.equal(missingCall.isError, true)

    // Plug dsh-image-gen back in -> immediately rediscovered
    liveTools = [makeFakeTool('present'), makeFakeTool('generate_image')]
    assert.deepEqual(
      bridge.describeTools(agent, 'hotplug-agent').map((d) => d.name).sort(),
      ['generate_image', 'present'],
    )
  })

  it('isolates a throwing third-party adapter without breaking healthy adapters or context composition', async () => {
    const warnings: string[] = []
    const supervisor = new AdapterSupervisor((msg) => warnings.push(msg))
    const faultyAdapter: ThirdPartyBridgeAdapter = {
      id: 'faulty-plugin',
      sourceLabel: 'Faulty Plugin',
      matchTools() {
        throw new Error('boom in matchTools')
      },
      buildGuidance() {
        throw new Error('boom in buildGuidance')
      },
    }
    const adapters = [faultyAdapter, ...createBuiltinBridgeAdapters()]

    const liveTools = new Map<string, any>([
      ['present', makeFakeTool('present')],
      ['generate_image', makeFakeTool('generate_image')],
    ])
    assert.deepEqual(supervisor.matchTools(faultyAdapter, liveTools), [])
    for (const a of adapters.slice(1)) supervisor.matchTools(a, liveTools)
    assert.equal(supervisor.getHealth('faulty-plugin').status, 'error')
    assert.match(supervisor.getHealth('faulty-plugin').error ?? '', /boom in matchTools/)
    assert.equal(warnings.length > 0, true)

    const ctx: any = { logger: { debug() {}, info() {}, warn() {}, error() {} } }
    const agent: any = { id: 'iso-agent', session: { id: 'iso-agent', header: { cwd: '/tmp' } } }
    const result = await composeBridgeContext({
      ctx,
      agent,
      config: createDefaultBridgeConfig(),
      defaultContextDir: tmpdir(),
      adapters,
      supervisor,
      rawSections: [{ name: 'deployment:soul', order: 0, text: 'Healthy Soul' }],
      forwardedTools: [
        { name: 'present', description: 'Present', inputSchema: {} },
        { name: 'generate_image', description: 'Gen', inputSchema: {} },
      ],
    })

    const names = result.sections.map((s) => s.name)
    assert.ok(names.includes('dsh:soul'))
    assert.ok(names.includes('dsh:mcp-tools'))
    assert.ok(names.includes('dsh:present-guidance'))
    assert.ok(names.includes('dsh:image-gen'))
    assert.equal(supervisor.getHealth('dsh-image-gen').status, 'ok')
    assert.equal(supervisor.getHealth('dsh-present').status, 'ok')
  })

  it('enforces per-$DSH_HOME isolation, single-.md validation, and deterministic order sorting', async () => {
    const homeA = mkdtempSync(join(tmpdir(), 'dsh-home-a-'))
    const homeB = mkdtempSync(join(tmpdir(), 'dsh-home-b-'))
    const dirA = join(homeA, 'dsh-agy-acp')
    const dirB = join(homeB, 'dsh-agy-acp')
    mkdirSync(dirA, { recursive: true })
    mkdirSync(dirB, { recursive: true })

    writeFileSync(join(dirA, 'first.md'), 'HOME_A_FIRST_RULE')
    writeFileSync(join(dirA, 'second.md'), 'HOME_A_SECOND_RULE')
    writeFileSync(join(dirA, 'ignored.txt'), 'NOT_MARKDOWN_MUST_BE_SKIPPED')
    writeFileSync(join(dirB, 'first.md'), 'HOME_B_SECRET_MUST_NOT_LEAK')

    const prevHome = process.env.DSH_HOME
    try {
      process.env.DSH_HOME = homeA
      const supervisor = new AdapterSupervisor()
      const adapters = createBuiltinBridgeAdapters()
      const configA: BridgeConfigV1 = {
        version: 1,
        tools: { cordisDefaultEnabled: false, selectedPresetId: null, presetTools: {}, thirdPartyTools: {} },
        context: {
          items: [
            { kind: 'file', id: 'local:2', label: 'Second', filePath: 'second.md', enabled: true, order: 50 },
            { kind: 'plugin', id: 'plugin:dsh:soul', sectionId: 'dsh:soul', adapterId: 'dsh-soul-memory', sourceLabel: 'dsh-soul-memory', enabled: true, order: 20 },
            { kind: 'file', id: 'local:1', label: 'First', filePath: 'first.md', enabled: true, order: 10 },
            { kind: 'file', id: 'local:txt', label: 'Non-MD', filePath: 'ignored.txt', enabled: true, order: 15 },
          ],
        },
      }

      const ctx: any = { logger: { debug() {}, info() {}, warn() {}, error() {} } }
      const agent: any = { id: 'home-a-agent', session: { id: 'home-a-agent', header: { cwd: '/tmp' } } }
      const composed = await composeBridgeContext({
        ctx,
        agent,
        config: configA,
        dshHome: homeA,
        defaultContextDir: dirA,
        adapters,
        supervisor,
        rawSections: [{ name: 'deployment:soul', order: 0, text: 'SOUL_A' }],
        forwardedTools: [],
      })

      const joined = composed.sections.map((s) => s.text).join('\n')
      assert.equal(joined.includes('HOME_B_SECRET_MUST_NOT_LEAK'), false)
      assert.equal(joined.includes('NOT_MARKDOWN_MUST_BE_SKIPPED'), false)
      assert.equal(joined.includes('HOME_A_FIRST_RULE'), true)
      assert.equal(joined.includes('SOUL_A'), true)
      assert.equal(joined.includes('HOME_A_SECOND_RULE'), true)

      // Strictly ordered: order 10 (First) < order 20 (SOUL) < order 50 (Second)
      const posFirst = joined.indexOf('HOME_A_FIRST_RULE')
      const posSoul = joined.indexOf('SOUL_A')
      const posSecond = joined.indexOf('HOME_A_SECOND_RULE')
      assert.ok(posFirst < posSoul && posSoul < posSecond)
    } finally {
      if (prevHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = prevHome
    }
  })

  it('strictly excludes PTC presets, enumerates non-PTC preset tools, and gates /api/agy-acp-bridge routes to owner peers', async () => {
    const tempHome = mkdtempSync(join(tmpdir(), 'dsh-bridge-routes-'))
    const mdDir = join(tempHome, 'dsh-agy-acp')
    mkdirSync(mdDir, { recursive: true })
    writeFileSync(join(mdDir, 'rules.md'), '# Rules')
    writeFileSync(join(mdDir, 'notes.txt'), 'not markdown')

    const prevHome = process.env.DSH_HOME
    process.env.DSH_HOME = tempHome
    try {
      const stdTools = [makeFakeTool('present', 'Present files'), makeFakeTool('notebook_read', 'Read notebook')]
      const ptcTools = [makeFakeTool('run_code', 'PTC runner'), makeFakeTool('secret_ptc_tool', 'Should never appear')]
      const globalTools = [makeFakeTool('cordis_inspect', 'Inspect'), makeFakeTool('memory_recall', 'Recall')]

      const handlers = new Map<string, (req: any, res: any, peer?: unknown) => Promise<void>>()
      const ctx: any = {
        logger: { debug() {}, info() {}, warn() {}, error() {} },
        tools: {
          getAll: (scope?: unknown) => {
            if (scope === 'scope-standard') return stdTools
            if (scope === 'scope-ptc') return ptcTools
            return globalTools
          },
          get: (name: string, scope?: unknown) => {
            const list = scope === 'scope-standard' ? stdTools : scope === 'scope-ptc' ? ptcTools : globalTools
            return list.find((t) => t.name === name)
          },
        },
        agentPresets: {
          list: async () => [
            { id: 'standard-zh', name: 'Standard ZH' },
            { id: 'ptc-pro', name: 'PTC Pro' },
          ],
          compositionInventory: async () => [
            { id: 'standard-zh', rows: [{ moduleName: '@deepseek-ai/dsh-tools', enabled: true }] },
            { id: 'ptc-pro', rows: [{ moduleName: '@deepseek-ai/dsh-tool-registry-ptc', enabled: true }] },
          ],
          acquireScope: async (id: string) => ({
            key: id === 'standard-zh' ? 'scope-standard' : 'scope-ptc',
            dispose: () => {},
          }),
        },
        webServer: {
          register(opts: any) {
            handlers.set(opts.path, opts.handler)
            return () => {}
          },
        },
      }

      const store = new BridgeConfigStore(ctx)
      const supervisor = new AdapterSupervisor()
      const adapters = createBuiltinBridgeAdapters()

      const discovered = await discoverToolsForSettings(ctx, store.getConfig(), adapters, supervisor)
      assert.deepEqual(discovered.presets.map((p) => p.id), ['standard-zh'])
      assert.deepEqual(discovered.presets[0]!.tools.map((t) => t.name), ['notebook_read', 'present'])
      assert.equal(discovered.presets.some((p) => p.id === 'ptc-pro'), false)

      const unregister = registerBridgeWebRoutes({ ctx, store, adapters, supervisor })
      const invoke = async (method: string, url: string, body?: unknown, peer: unknown = { principal: { kind: 'owner' } }) => {
        const chunks = body !== undefined ? [Buffer.from(JSON.stringify(body), 'utf8')] : []
        const req = Object.assign((async function* () { yield* chunks })(), { method, url })
        let statusCode = 200
        let raw = ''
        const res = {
          set statusCode(code: number) { statusCode = code },
          get statusCode() { return statusCode },
          setHeader() {},
          end(data = '') { raw = String(data) },
        }
        await handlers.get('/api/agy-acp-bridge')!(req, res, peer)
        return { status: statusCode, json: raw ? JSON.parse(raw) : undefined }
      }

      // Non-owner blocked with 403
      assert.equal((await invoke('GET', '/api/agy-acp-bridge/state', undefined, null)).status, 403)
      assert.equal((await invoke('GET', '/api/agy-acp-bridge/state', undefined, { principal: { kind: 'viewer' } })).status, 403)

      // Owner reads full state + .md-only file list
      const stateRes = await invoke('GET', '/api/agy-acp-bridge/state')
      assert.equal(stateRes.status, 200)
      assert.equal(stateRes.json.presets.length, 1)
      assert.equal(stateRes.json.presets[0].id, 'standard-zh')
      assert.equal(stateRes.json.defaultContextDir, mdDir)

      const filesRes = await invoke('GET', '/api/agy-acp-bridge/files')
      assert.equal(filesRes.status, 200)
      assert.deepEqual((filesRes.json.entries ?? filesRes.json.files).map((f: any) => f.name), ['rules.md'])

      // PUT persists config cleanly
      const putRes = await invoke('PUT', '/api/agy-acp-bridge/config', {
        version: 1,
        tools: { cordisDefaultEnabled: true, selectedPresetId: 'standard-zh', presetTools: { present: true }, thirdPartyTools: { memory_recall: false } },
        context: {
          items: [
            { kind: 'file', id: 'local:rules', label: 'rules.md', filePath: 'rules.md', enabled: true, order: 15 },
          ],
        },
      })
      assert.equal(putRes.status, 200)
      assert.equal(putRes.json.config.tools.cordisDefaultEnabled, true)
      assert.equal(putRes.json.config.context.items.length, 1)

      unregister()
    } finally {
      if (prevHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = prevHome
    }
  })

  it('blocks path traversal, symlink escapes outside $DSH_HOME, malformed /config (400), and fail-closes PTC presets on inventory failure', async () => {
    const homeA = mkdtempSync(join(tmpdir(), 'dsh-bridge-sec-a-'))
    const homeB = mkdtempSync(join(tmpdir(), 'dsh-bridge-sec-b-'))
    const dirA = join(homeA, 'dsh-agy-acp')
    const dirB = join(homeB, 'dsh-agy-acp')
    mkdirSync(dirA, { recursive: true })
    mkdirSync(dirB, { recursive: true })
    const secretMd = join(dirB, 'secret.md')
    const secretTxt = join(homeB, 'passwd.txt')
    writeFileSync(secretMd, 'CROSS_HOME_SECRET_LEAK')
    writeFileSync(secretTxt, 'NON_MD_SYMLINK_LEAK')
    symlinkSync(secretTxt, join(dirA, 'leak-txt.md'))
    symlinkSync(secretMd, join(dirA, 'leak-home.md'))

    const prevHome = process.env.DSH_HOME
    process.env.DSH_HOME = homeA
    try {
      const handlers = new Map<string, (req: any, res: any, peer?: unknown) => Promise<void>>()
      const ctx: any = {
        logger: { debug() {}, info() {}, warn() {}, error() {} },
        tools: {
          getAll: () => [{
            name: 'broken_schema_tool',
            description: 'Non-cloneable schema',
            parameters: { type: 'object', fn: () => 'cannot clone' },
            output: { schema: { type: 'string' }, render: () => [] },
            execute: async () => 'ok',
          }],
          get: () => undefined,
        },
        agentPresets: {
          list: async () => [{ id: 'ptc-pro', name: 'PTC Pro' }],
          compositionInventory: async () => { throw new Error('inventory boom') },
        },
        webServer: {
          register(opts: any) {
            handlers.set(opts.path, opts.handler)
            return () => {}
          },
        },
      }
      const store = new BridgeConfigStore(ctx)
      const supervisor = new AdapterSupervisor(() => {})
      const adapters = createBuiltinBridgeAdapters()

      // 1. compositionInventory failure fails closed (0 presets exposed)
      const discovered = await discoverToolsForSettings(ctx, store.getConfig(), adapters, supervisor)
      assert.equal(discovered.presets.length, 0)

      // 2. composeBridgeContext rejects traversal & symlink escapes
      const agent: any = { id: 'sec-agent', session: { id: 'sec-agent', header: { cwd: '/tmp' } } }
      const composed = await composeBridgeContext({
        ctx,
        agent,
        config: {
          version: 1,
          tools: { cordisDefaultEnabled: false, selectedPresetId: null, presetTools: {}, thirdPartyTools: {} },
          context: {
            items: [
              { kind: 'file', id: 'f1', filePath: secretMd, enabled: true, order: 10 },
              { kind: 'file', id: 'f2', filePath: 'leak-txt.md', enabled: true, order: 20 },
              { kind: 'file', id: 'f3', filePath: 'leak-home.md', enabled: true, order: 30 },
            ],
          },
        },
        dshHome: homeA,
        defaultContextDir: dirA,
        adapters,
        supervisor,
        rawSections: [],
        forwardedTools: [],
      })
      const textOut = composed.sections.map((s) => s.text).join('\n')
      assert.equal(textOut.includes('CROSS_HOME_SECRET_LEAK'), false)
      assert.equal(textOut.includes('NON_MD_SYMLINK_LEAK'), false)

      // 3. Routes reject /files?dir outside $DSH_HOME with 403 and malformed /config with 400
      const unregister = registerBridgeWebRoutes({ ctx, store, adapters, supervisor })
      const invoke = async (method: string, url: string, body?: unknown) => {
        const chunks = body !== undefined ? [Buffer.from(JSON.stringify(body), 'utf8')] : []
        const req = Object.assign((async function* () { yield* chunks })(), { method, url })
        let statusCode = 200
        let raw = ''
        const res = {
          set statusCode(code: number) { statusCode = code },
          get statusCode() { return statusCode },
          setHeader() {},
          end(data = '') { raw = String(data) },
        }
        await handlers.get('/api/agy-acp-bridge')!(req, res, { principal: { kind: 'owner' } })
        return { status: statusCode, json: raw ? JSON.parse(raw) : undefined }
      }

      assert.equal((await invoke('GET', `/api/agy-acp-bridge/files?dir=${encodeURIComponent(homeB)}`)).status, 403)
      assert.equal((await invoke('GET', '/api/agy-acp-bridge/files?dir=../../../../etc')).status, 403)
      assert.equal((await invoke('PUT', '/api/agy-acp-bridge/config', { tools: { cordisDefaultEnabled: 'yes' } })).status, 400)
      assert.equal((await invoke('PUT', '/api/agy-acp-bridge/config', {
        context: { items: [{ kind: 'file', id: 'esc', enabled: true, order: 0, filePath: secretMd }] },
      })).status, 400)

      unregister()
    } finally {
      if (prevHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = prevHome
    }
  })
})

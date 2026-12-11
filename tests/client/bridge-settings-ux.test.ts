import assert from 'node:assert/strict'
import test from 'node:test'
import type { BridgeStateResponse } from '../../src/shared/bridge-contracts.ts'
import { BRIDGE_MESSAGES_EN, BRIDGE_MESSAGES_ZH } from '../../src/client/features/bridge-settings/messages.ts'
import { applyOptimisticBridgePatch } from '../../src/client/features/bridge-settings/optimistic.ts'
import {
  quotaLevelForPct,
  SETTINGS_UX_MESSAGES_EN,
  SETTINGS_UX_MESSAGES_ZH,
} from '../../src/client/features/settings-panel/extra-messages.ts'
import { settingsPanelCss } from '../../src/client/features/settings-panel/styles.ts'
import { readFileSync } from 'node:fs'

function sampleBridgeState(): BridgeStateResponse {
  return {
    dshHome: '/tmp/dsh-home',
    defaultContextDir: '/tmp/dsh-home/dsh-agy-acp',
    config: {
      version: 1,
      tools: {
        cordisDefaultEnabled: true,
        selectedPresetId: 'standard-zh',
        presetTools: { present: true, search: false },
        thirdPartyTools: { image_gen: true },
      },
      context: {
        items: [
          { kind: 'plugin', id: 'dsh:soul', enabled: true, order: 0, sectionId: 'dsh:soul', adapterId: 'dsh-bridge', sourceLabel: 'DSH' },
          { kind: 'file', id: 'file:notes', enabled: true, order: 10, filePath: 'notes.md', label: 'notes.md' },
        ],
      },
    },
    cordisTools: [
      { name: 'read_file', description: 'Read', sourceLabel: 'Cordis', enabled: true },
      { name: 'write_file', description: 'Write', sourceLabel: 'Cordis', enabled: true },
    ],
    presets: [
      {
        id: 'standard-zh',
        name: 'Standard ZH',
        tools: [
          { name: 'present', description: 'Deliverables', sourceLabel: 'Standard ZH', enabled: true },
          { name: 'search', description: 'Search web', sourceLabel: 'Standard ZH', enabled: false },
        ],
      },
    ],
    thirdPartyTools: [
      { name: 'image_gen', description: 'Generate image', sourceLabel: 'dsh-image-gen', adapterId: 'dsh-image-gen', adapterStatus: 'ok', enabled: true },
    ],
    contextItems: [
      { id: 'dsh:soul', kind: 'plugin', enabled: true, order: 0, title: 'SOUL', sourceLabel: 'DSH', sectionId: 'dsh:soul', adapterId: 'dsh-bridge', byteSize: 0, status: 'ok' },
      { id: 'file:notes', kind: 'file', enabled: true, order: 10, title: 'notes.md', sourceLabel: 'Local .md file', filePath: 'notes.md', byteSize: 66, status: 'ok' },
    ],
    totalContextBytes: 66,
  }
}

test('applyOptimisticBridgePatch updates Cordis, preset tools, and third-party tools in 0ms', () => {
  const prev = sampleBridgeState()
  const next = applyOptimisticBridgePatch(prev, {
    tools: {
      cordisDefaultEnabled: false,
      presetTools: { present: false, search: true },
      thirdPartyTools: { image_gen: false },
    },
  })

  assert.equal(next.config.tools.cordisDefaultEnabled, false)
  assert.deepEqual(next.cordisTools.map((t) => t.enabled), [false, false])
  assert.deepEqual(next.presets[0]!.tools.map((t) => [t.name, t.enabled]), [['present', false], ['search', true]])
  assert.equal(next.thirdPartyTools[0]!.enabled, false)
  assert.equal(prev.config.tools.cordisDefaultEnabled, true)
  assert.equal(prev.presets[0]!.tools[0]!.enabled, true)
})

test('applyOptimisticBridgePatch adds, reorders, and removes context items deterministically', () => {
  const prev = sampleBridgeState()

  const added = applyOptimisticBridgePatch(prev, {
    context: {
      items: [
        ...prev.config.context.items,
        { kind: 'file', id: 'file:extra', enabled: true, order: 20, filePath: 'sub/extra.md' },
      ],
    },
  })
  assert.equal(added.contextItems.length, 3)
  assert.equal(added.contextItems[2]!.title, 'extra.md')
  assert.equal(added.contextItems[2]!.filePath, 'sub/extra.md')

  const reordered = applyOptimisticBridgePatch(prev, {
    context: {
      items: [
        { kind: 'file', id: 'file:notes', enabled: true, order: 0, filePath: 'notes.md', label: 'notes.md' },
        { kind: 'plugin', id: 'dsh:soul', enabled: true, order: 10, sectionId: 'dsh:soul', adapterId: 'dsh-bridge', sourceLabel: 'DSH' },
      ],
    },
  })
  assert.deepEqual(reordered.contextItems.map((i) => i.id), ['file:notes', 'dsh:soul'])
  assert.equal(reordered.contextItems[0]!.byteSize, 66)

  const removed = applyOptimisticBridgePatch(prev, {
    context: {
      items: [prev.config.context.items[0]!],
    },
  })
  assert.deepEqual(removed.contextItems.map((i) => i.id), ['dsh:soul'])
})

test('quotaLevelForPct enforces >50% ok, 50%-25% warn, and <=25% low thresholds', () => {
  assert.equal(quotaLevelForPct(100), 'ok')
  assert.equal(quotaLevelForPct(51), 'ok')
  assert.equal(quotaLevelForPct(50), 'warn')
  assert.equal(quotaLevelForPct(26), 'warn')
  assert.equal(quotaLevelForPct(25), 'low')
  assert.equal(quotaLevelForPct(0), 'low')
})

test('settings UX EN/ZH dictionaries, tab label, neon quota bar, and drag overlay CSS are verified', () => {
  assert.deepEqual(Object.keys(BRIDGE_MESSAGES_EN).sort(), Object.keys(BRIDGE_MESSAGES_ZH).sort())
  assert.deepEqual(Object.keys(SETTINGS_UX_MESSAGES_EN).sort(), Object.keys(SETTINGS_UX_MESSAGES_ZH).sort())
  assert.ok(readFileSync('src/client/messages.ts', 'utf8').includes("'settings.subTab.toolsContext': '拼多多'"))
  assert.ok(!settingsPanelCss.includes('body[data-ds-dark-theme]'))
  assert.ok(!settingsPanelCss.includes('agy-acp-cmdk'))
  assert.ok(settingsPanelCss.includes('agy-acp-context-drag-overlay'))
  assert.ok(settingsPanelCss.includes('data-drag-placeholder="true"'))
  assert.ok(settingsPanelCss.includes('linear-gradient(90deg, #4285f4'))
  assert.ok(settingsPanelCss.includes('html[data-agy-static="true"] .agy-acp-skeleton-line'))
  assert.ok(settingsPanelCss.includes('prefers-reduced-motion: reduce'))
})

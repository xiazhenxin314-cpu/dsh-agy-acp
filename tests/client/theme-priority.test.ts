import assert from 'node:assert/strict'
import test from 'node:test'
import type { AgyThemeConfigSnapshot } from '../../src/shared/contracts.ts'
import { resolveActiveTheme } from '../../src/client/features/theme-engine/priority.ts'

const config: AgyThemeConfigSnapshot = {
  dshTheme: 'editorial-warm',
  agyTheme: 'gemini-optical',
}

test('DSH and AGY each resolve their own independently persisted skin', () => {
  assert.equal(resolveActiveTheme(true, false, config), 'editorial-warm')
  assert.equal(resolveActiveTheme(true, true, config), 'gemini-optical')
  assert.equal(resolveActiveTheme(true, true, { ...config, agyTheme: 'dsh-native' }), 'dsh-native')
  assert.equal(resolveActiveTheme(true, false, { ...config, agyTheme: 'prism-titanium' }), 'editorial-warm')
})

test('switching engines always restores each engine’s persisted preset without overriding the other', () => {
  const custom: AgyThemeConfigSnapshot = { dshTheme: 'dsh-native', agyTheme: 'prism-titanium' }
  assert.equal(resolveActiveTheme(true, true, custom), 'prism-titanium')
  assert.equal(resolveActiveTheme(true, false, custom), 'dsh-native')
  assert.equal(resolveActiveTheme(true, true, custom), 'prism-titanium')
})

test('the host theme gate disables overrides for both engines', () => {
  assert.equal(resolveActiveTheme(false, true, config), 'dsh-native')
  assert.equal(resolveActiveTheme(false, false, config), 'dsh-native')
})

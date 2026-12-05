import assert from 'node:assert/strict'
import test from 'node:test'
import type { AgyThemeConfigSnapshot } from '../../src/shared/contracts.ts'
import { resolveActiveTheme } from '../../src/client/features/theme-engine/priority.ts'

const config: AgyThemeConfigSnapshot = {
  activeTheme: 'editorial-warm', agyAutoTheme: 'gemini-optical', agyAutoLink: true, manualOverride: false,
}

test('manual selection can restore native even in an automatically themed AGY session', () => {
  const manual = { ...config, activeTheme: 'dsh-native', manualOverride: true } as const
  assert.equal(resolveActiveTheme(true, true, manual), 'dsh-native')
  assert.equal(resolveActiveTheme(true, true, { ...config, manualOverride: true }), 'editorial-warm')
})

test('auto-link uses the configured AGY preset only when enabled and in an AGY session', () => {
  assert.equal(resolveActiveTheme(true, true, config), 'gemini-optical')
  assert.equal(resolveActiveTheme(true, false, config), 'editorial-warm')
  assert.equal(resolveActiveTheme(true, true, { ...config, agyAutoLink: false }), 'editorial-warm')
})

test('the host theme gate beats both a manual choice and auto-linking', () => {
  assert.equal(resolveActiveTheme(false, true, { ...config, manualOverride: true }), 'dsh-native')
  assert.equal(resolveActiveTheme(false, true, config), 'dsh-native')
})

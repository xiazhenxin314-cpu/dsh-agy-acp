import assert from 'node:assert/strict'
import test from 'node:test'
import {
  THEME_BOOT_HINT_KEY,
  clearThemeBootHint,
  readThemeBootHint,
  writeThemeBootHint,
} from '../../src/client/features/theme-engine/boot-hint.ts'

function memoryStorage() {
  const map = new Map<string, string>()
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v) },
    removeItem: (k: string) => { map.delete(k) },
  }
}

test('theme boot hint round-trips valid non-native preset and staticVisualMode', () => {
  const store = memoryStorage()
  writeThemeBootHint({ active: 'gemini-optical', family: 'agy-acp', staticVisualMode: true }, store)
  assert.deepEqual(readThemeBootHint(store), {
    schemaVersion: 1,
    active: 'gemini-optical',
    family: 'agy-acp',
    staticVisualMode: true,
  })
  clearThemeBootHint(store)
  assert.equal(readThemeBootHint(store), undefined)
})

test('theme boot hint fails closed and clears malformed, unknown, or wrong-version payloads', () => {
  const store = memoryStorage()
  for (const bad of [
    '{not-json',
    JSON.stringify({ schemaVersion: 2, active: 'gemini-optical', family: 'agy-acp', staticVisualMode: false }),
    JSON.stringify({ schemaVersion: 1, active: 'dsh-native', family: 'agy-acp', staticVisualMode: false }),
    JSON.stringify({ schemaVersion: 1, active: 'unknown-theme', family: 'agy-acp', staticVisualMode: false }),
    JSON.stringify({ schemaVersion: 1, active: 'gemini-optical', family: 'other', staticVisualMode: false }),
  ]) {
    store.setItem(THEME_BOOT_HINT_KEY, bad)
    assert.equal(readThemeBootHint(store), undefined)
    assert.equal(store.map.has(THEME_BOOT_HINT_KEY), false)
  }
})

test('theme boot hint tolerates absent or throwing storage without throwing', () => {
  assert.equal(readThemeBootHint(null), undefined)
  const throwing = {
    getItem: () => { throw new Error('SecurityError') },
    setItem: () => { throw new Error('QuotaExceededError') },
    removeItem: () => { throw new Error('SecurityError') },
  }
  assert.doesNotThrow(() => writeThemeBootHint({ active: 'gemini-optical', family: 'agy-acp', staticVisualMode: false }, throwing))
  assert.equal(readThemeBootHint(throwing), undefined)
  assert.doesNotThrow(() => clearThemeBootHint(throwing))
})

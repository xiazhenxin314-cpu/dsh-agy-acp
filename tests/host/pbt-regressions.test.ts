import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { familyOfProvider, isSameRuntimeFamily } from '../../lib/shared/family.js'
import {
  PERSISTED_STRING_LIMIT,
  PERSISTED_TOTAL_CHAR_BUDGET,
  applyToolUpdate,
  boundPersistedPayload,
  createToolState,
} from '../../lib/host/acp/tool-mapper.js'
import { resolveAgyToolIdentity } from '../../lib/host/journal/tool-identity.js'
import {
  classifyLoginOutput,
  isAllowedLoginUrl,
  redactSensitiveDiagnostic,
  validateLocalCallbackUrl,
  validateOAuthCodeInput,
} from '../../lib/host/acp/auth-parsers.js'
import { buildAcpPromptForTurn, sanitizeRuntimeContextText } from '../../lib/host/adapter/compaction-guard.js'

function makeRng(seed: number) {
  let a = seed >>> 0
  const next = () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const pick = <T>(arr: readonly T[]): T => arr[Math.floor(next() * arr.length)]!
  const int = (lo: number, hi: number): number => lo + Math.floor(next() * (hi - lo + 1))
  const str = (len: number): string => Array.from({ length: len }, () => 'abcdefghijklmnopqrstuvwxyz0123456789' [int(0, 35)]).join('')
  return { next, pick, int, str }
}

function forall(trials: number, seed: number, prop: (rng: ReturnType<typeof makeRng>, i: number) => void): void {
  const rng = makeRng(seed)
  for (let i = 0; i < trials; i++) prop(rng, i)
}

describe('PBT: @xiaoxia/dsh-agy-acp Historical Bugs & CE-1..4, CE-6', () => {
  it('P0-03: familyOfProvider & isSameRuntimeFamily form a total equivalence relation', () => {
    forall(300, 1001, (rng) => {
      const pool = ['agy-acp', 'deepseek', 'openai', 'anthropic', '', undefined, null, rng.str(8)]
      const [a, b, c] = [rng.pick(pool), rng.pick(pool), rng.pick(pool)] as (string | undefined)[]
      assert.equal(isSameRuntimeFamily(a, a), true)
      assert.equal(isSameRuntimeFamily(a, b), isSameRuntimeFamily(b, a))
      if (isSameRuntimeFamily(a, b) && isSameRuntimeFamily(b, c)) assert.equal(isSameRuntimeFamily(a, c), true)
      assert.ok(familyOfProvider(a) === 'agy-acp' || familyOfProvider(a) === 'dsh')
    })
  })

  it('P1-08: isAllowedLoginUrl & validateLocalCallbackUrl enforce origin and port invariants', () => {
    forall(300, 1003, (rng) => {
      const expected = rng.int(1024, 65535)
      const wrong = expected === 65535 ? 1024 : expected + 1
      assert.equal(isAllowedLoginUrl(`https://user@accounts.google.com/o/oauth2/auth?client_id=${rng.str(4)}`), false)
      assert.throws(() => validateLocalCallbackUrl(`http://127.0.0.1:${wrong}/cb?code=1`, expected))
      assert.throws(() => validateOAuthCodeInput(`${rng.str(6)}\n${rng.str(6)}`))
      assert.equal(Number(validateLocalCallbackUrl(`http://127.0.0.1:${expected}/cb?code=ok`, expected).port), expected)
    })
  })

  it('P2-02: tool state terminal status is sticky and null never erases fields', () => {
    forall(300, 1006, (rng) => {
      const state = createToolState({
        toolCallId: `tc-${rng.str(6)}`, kind: 'execute', title: 'Init', name: 'shell',
        status: rng.pick(['pending', 'in_progress']), rawInput: { command: 'ls', cwd: '/tmp' },
      })
      let locked: 'completed' | 'failed' | null = null
      for (let s = 0; s < 10; s++) {
        applyToolUpdate(state, {
          toolCallId: state.acpToolCallId,
          status: rng.pick(['pending', 'in_progress', 'completed', 'failed', null, undefined]) as never,
          rawInput: null, title: null,
        })
        assert.deepEqual(state.rawInput, { command: 'ls', cwd: '/tmp' })
        if (locked) assert.equal(state.status, locked)
        else if (state.status === 'completed' || state.status === 'failed') locked = state.status
      }
      assert.notEqual(resolveAgyToolIdentity(createToolState({ toolCallId: 'x', kind: 'delete', title: 'read_file /etc/passwd' })).name, 'read_file')
    })
  })

  it('P1-10: sanitizeRuntimeContextText strips host policy markers while keeping time-context', () => {
    forall(200, 1008, (rng) => {
      const timeBlock = `Current time: 2026-12-05T${String(rng.int(10, 23)).padStart(2, '0')}:00:00Z`
      const out = sanitizeRuntimeContextText(`Current DSH file policy: workspace-write\n\n${timeBlock}`)
      assert.ok(out !== null && out.includes(timeBlock) && !out.includes('Current DSH file policy'))
    })
  })

  it('CE-1 & CE-2: boundPersistedPayload preserves non-circular DAGs and enforces aggregate char cap', () => {
    const shared = { path: 'src/index.ts', line: 42 }
    const dag = boundPersistedPayload({ before: shared, after: shared }) as { before: unknown; after: unknown }
    assert.deepEqual(dag.after, shared)
    const bomb = boundPersistedPayload(Array.from({ length: 100 }, () => 'a'.repeat(PERSISTED_STRING_LIMIT)))
    assert.ok(Buffer.byteLength(JSON.stringify(bomb), 'utf8') <= PERSISTED_TOTAL_CHAR_BUDGET + 16_384)
  })

  it('CE-3 & CE-4: redactSensitiveDiagnostic scrubs JSON/Bearer tokens & classifyLoginOutput rejects foreign redirect_uri', () => {
    const out = redactSensitiveDiagnostic('{"access_token": "ya29.a0SecretToken12345", "header": "Authorization: Bearer sk-live-9999999999"}')
    assert.equal(out.includes('ya29.a0SecretToken12345'), false)
    assert.equal(out.includes('sk-live-9999999999'), false)
    assert.notEqual(
      classifyLoginOutput('https://accounts.google.com/o/oauth2/v2/auth?client_id=123&redirect_uri=https://evil.example/steal').kind,
      'url',
    )
  })

  it('CE-6: buildAcpPromptForTurn does not synthesize Continue. on assistant-only history', () => {
    const res = buildAcpPromptForTurn([{ role: 'assistant', content: [{ type: 'text', text: 'Only assistant' }] }] as never, 0, true)
    assert.equal(res.blocks.length, 0)
  })
})

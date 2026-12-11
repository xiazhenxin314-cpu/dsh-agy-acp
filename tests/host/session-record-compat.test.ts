import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  createRecordAccess,
  resolveSessionRecordModule,
  type SessionRecordModule,
} from '../../lib/host/session-record-compat.js'

/** A stub writer that returns its own label instead of committing a record. */
function appendStub(label: string): NonNullable<SessionRecordModule['appendPluginRecord']> {
  return () => label
}

/** A stub reader that returns a fixed record. */
function readStub(label: string): NonNullable<SessionRecordModule['pluginRecordOf']> {
  return () => ({ type: 'plugin:test/record', data: { label } })
}

/** Stands in for the Session class that built the session being written to. */
class HostSession {}

const sessionModule: SessionRecordModule = {
  Session: HostSession,
  appendPluginRecord: appendStub('session'),
  pluginRecordOf: readStub('session'),
}

test('the store is preferred when it exports both record functions', async () => {
  const store: SessionRecordModule = {
    appendPluginRecord: appendStub('store'),
    pluginRecordOf: readStub('store'),
  }
  const resolved = await resolveSessionRecordModule(sessionModule, async () => store)
  assert.equal(resolved, store)
})

test('the session package stays the fallback when the store cannot be imported', async () => {
  const resolved = await resolveSessionRecordModule(sessionModule, async () => {
    throw new Error('Cannot find package @deepseek-ai/dsh-session-store')
  })
  assert.equal(resolved, sessionModule)
})

test('a store without the pair falls back instead of mixing two implementations', async () => {
  const resolved = await resolveSessionRecordModule(
    sessionModule,
    async () => ({ pluginRecordOf: readStub('store') }),
  )
  assert.equal(resolved, sessionModule)
})

test('a store built the session class it appended to', () => {
  const store: SessionRecordModule = {
    Session: HostSession,
    appendPluginRecord: appendStub('store'),
    pluginRecordOf: readStub('store'),
  }
  const access = createRecordAccess(store, sessionModule)
  assert.equal(access.appendPluginRecord(new HostSession(), 'plugin:test/record', {}), 'store')
})

test('a foreign copy of the store never writes a host-owned session', () => {
  const foreign: SessionRecordModule = {
    Session: class ForeignSession {},
    appendPluginRecord: appendStub('store'),
    pluginRecordOf: readStub('store'),
  }
  const access = createRecordAccess(foreign, sessionModule)
  assert.equal(access.appendPluginRecord(new HostSession(), 'plugin:test/record', {}), 'session')
})

test('when no candidate class matches, the legacy session module keeps its behaviour', () => {
  const foreign: SessionRecordModule = {
    Session: class ForeignSession {},
    appendPluginRecord: appendStub('store'),
    pluginRecordOf: readStub('store'),
  }
  class OtherSession {}
  const access = createRecordAccess(foreign, sessionModule)
  assert.equal(access.appendPluginRecord(new OtherSession(), 'plugin:test/record', {}), 'session')
})

test('a runtime that exposes neither function keeps the existing throw path', () => {
  const access = createRecordAccess({})
  assert.throws(
    () => access.appendPluginRecord({} as never, 'plugin:test/record', {}),
    /DSH runtime does not expose appendPluginRecord/,
  )
})

test('reading prefers the store and needs no class match', () => {
  const store: SessionRecordModule = {
    Session: class ForeignSession {},
    appendPluginRecord: appendStub('store'),
    pluginRecordOf: readStub('store'),
  }
  const access = createRecordAccess(store, sessionModule)
  assert.deepEqual(
    access.pluginRecordOf({ type: 'plugin:test/record', data: {} }),
    { type: 'plugin:test/record', data: { label: 'store' } },
  )
})

test('the manual reader fallback recognises plugin records and ignores known events', () => {
  const access = createRecordAccess({}, {})
  assert.deepEqual(
    access.pluginRecordOf({ type: 'plugin:test/record', data: { value: 1 } }),
    { type: 'plugin:test/record', data: { value: 1 } },
  )
  assert.equal(access.pluginRecordOf({ type: 'turn/start', data: {} }), undefined)
  assert.equal(access.pluginRecordOf(undefined), undefined)
  assert.equal(access.pluginRecordOf('plugin:test/record'), undefined)
})

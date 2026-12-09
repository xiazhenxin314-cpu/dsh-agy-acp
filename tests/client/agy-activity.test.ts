import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { setImmediate as drain } from 'node:timers/promises'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { createFixture, findAllElements, findElement } from './bundle-fixture.ts'

const code = await readFile(new URL('../../lib/client.js', import.meta.url), 'utf8')
const ALLOWED = new Set(['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client', '@deepseek-ai/cordis'])

/** Minimal `uiConversation` port: records the Definitions the client registers. */
function createUiConversationPort() {
  const definitions = new Set<unknown>()
  return {
    definitions,
    port: {
      events: {
        register(definition: unknown) {
          definitions.add(definition)
          return () => { definitions.delete(definition) }
        },
      },
    },
  }
}

function loadClient() {
  const declarations: { id: string; factory: (load: (id: string) => unknown) => unknown }[] = []
  runInNewContext(code, {
    AbortController,
    setInterval,
    clearInterval,
    setTimeout,
    clearTimeout,
    queueMicrotask,
    window: { __ModuleLoader__: { load: (declaration: (typeof declarations)[number]) => declarations.push(declaration) } },
  }, { filename: 'lib/client.js', timeout: 1000 })
  const jsx = (type: unknown, props: unknown) => ({ type, props })
  const identity = (value: unknown) => value
  const client = declarations[0]!.factory(id => {
    assert.ok(ALLOWED.has(id), `Unexpected runtime require: ${id}`)
    if (id === 'react') {
      return {
        useSyncExternalStore: (_: unknown, get: () => unknown) => get(),
        useState: (init: unknown) => [typeof init === 'function' ? (init as () => unknown)() : init, identity],
        useRef: (init: unknown) => ({ current: init }),
        useId: () => 'test-id',
        useMemo: (fn: () => unknown) => fn(),
        useEffect: () => {},
      }
    }
    if (id === 'react/jsx-runtime') return { jsx, jsxs: jsx, Fragment: Symbol('Fragment') }
    return {}
  }) as { apply: (context: unknown) => void }
  assert.equal(typeof client.apply, 'function')
  return client
}

const noticeSource = {
  kind: 'agy-acp/notice',
  form: 'notice',
  summary: 'AGY 已恢复响应 · 子代理「researcher」有更新',
  role: 'researcher',
  waitDurationMs: 8000,
}

const userMessage = (source: unknown) => ({
  type: 'user/message',
  seq: 12,
  time: 1_700_000_000_000,
  data: { id: 'msg-1', role: 'user', content: [{ type: 'text', text: noticeSource.summary }], source },
})

function translated(key: string, params?: Record<string, unknown>) {
  return params === undefined ? key : `${key}:${JSON.stringify(params)}`
}

test('the resume notice claims its own user/message exclusively and builds an agy-notice node', async t => {
  const { definitions, port } = createUiConversationPort()
  const fixture = createFixture({ uiConversation: port })
  t.after(fixture.stop)
  loadClient().apply(fixture.context)
  await drain()
  const definition = [...definitions].find(
    candidate => (candidate as { kind?: unknown }).kind === 'agy-notice',
  ) as {
    kind: string
    target: string
    match: (event: unknown) => { id: string; role: string; exclusive?: true } | null
    start: (context: unknown, match: { event: unknown }) => unknown
    buildViewNode: (context: unknown) => { kind: string; target: string; data: unknown; groupTree?: string } | null
  } | undefined
  assert.ok(definition)
  assert.equal(definition.target, 'chat')

  const claim = definition.match(userMessage(noticeSource))
  // The claim is produced inside the bundle's VM realm, so compare its fields.
  assert.equal(claim?.id, 'msg-1')
  assert.equal(claim?.role, 'start')
  assert.equal(claim?.exclusive, true)
  assert.equal(definition.match(userMessage({ kind: 'user' })), null)
  assert.equal(definition.match({ type: 'assistant/message', data: { source: noticeSource } }), null)

  const event = userMessage(noticeSource)
  const state = definition.start(
    { key: 'notice', id: 'msg-1', kind: 'agy-notice', matches: [], start: { event: { ...event, location: { kind: 'unresolved' } } } },
    { event: { ...event, location: { kind: 'unresolved' } } },
  )
  const node = definition.buildViewNode({
    key: 'notice',
    id: 'msg-1',
    kind: 'agy-notice',
    state,
    start: { event: { ...event, location: { kind: 'unresolved' } }, location: { kind: 'unresolved' } },
    matches: [],
  })
  assert.ok(node)
  assert.equal(node.kind, 'agy-notice')
  assert.equal(node.target, 'chat')
  assert.equal(node.groupTree, 'input')
  assert.equal((node.data as { summary: string }).summary, noticeSource.summary)
  assert.equal((node.data as { role?: string }).role, 'researcher')
  assert.equal((node.data as { waitDurationMs?: number }).waitDurationMs, 8000)
})

test('the notice row localizes role and wait and keeps the durable account as its tooltip', async t => {
  const fixture = createFixture()
  t.after(fixture.stop)
  loadClient().apply(fixture.context)
  await drain()
  const entry = [...fixture.registrations].find(record => record.options.name === 'conversation.chat.node')
  assert.ok(entry)
  const tree = entry.render({
    node: { kind: 'agy-notice', data: { summary: noticeSource.summary, role: 'researcher', waitDurationMs: 8000 } },
    t: translated,
  })
  const row = findElement(tree, element => element.props.className === 'agy-notice')
  assert.ok(row)
  const text = findElement(tree, element => element.props.className === 'agy-notice__text')
  assert.ok(text)
  const content = String(text.props.children)
  assert.match(content, /notice\.role:.*researcher/)
  assert.match(content, /notice\.wait:.*duration\.seconds/)
  assert.equal(text.props.title, noticeSource.summary)
})

test('the subagent card shows role/type as the row summary and the real call duration only when measured', async t => {
  const fixture = createFixture()
  t.after(fixture.stop)
  loadClient().apply(fixture.context)
  await drain()
  const entry = [...fixture.registrations].find(record => record.options.name === 'tool.call.toolview')
  assert.ok(entry)
  const args: Record<string, string> = { Role: 'researcher', TypeName: 'worker', Prompt: 'Read the RFCs\nand report' }
  const disclosure = (expanded: boolean) => () => ({ expanded, setExpanded: () => {}, toggle: () => {} })

  const running = entry.render({
    toolName: 'invoke_subagent',
    block: { phase: 'start', args: { text: (key: string) => args[key] } },
    useDisclosure: disclosure(false),
    t: translated,
  })
  const summary = findElement(running, element => element.props.className === 'agy-subagent-card__summary')
  assert.equal(summary?.props.children, 'researcher · worker')
  assert.equal(findAllElements(running, element => element.props.className === 'agy-subagent-card__duration').length, 0)

  const expanded = entry.render({
    toolName: 'invoke_subagent',
    block: {
      kind: 'tool-result',
      isError: false,
      time: 1_700_000_005_000,
      callTime: 1_700_000_000_000,
      args: { text: (key: string) => args[key] },
    },
    useDisclosure: disclosure(true),
    t: translated,
  })
  const prompt = findElement(expanded, element => element.props.className === 'agy-subagent-card__prompt')
  assert.equal(prompt?.props.children, 'Read the RFCs\nand report')
  const duration = findElement(expanded, element => element.props.className === 'agy-subagent-card__duration')
  assert.match(String(duration?.props.children), /tool\.subagentDuration:.*duration\.seconds/)

  const fast = entry.render({
    toolName: 'invoke_subagent',
    block: {
      kind: 'tool-result',
      isError: false,
      time: 1_700_000_000_037,
      callTime: 1_700_000_000_000,
      args: { text: (key: string) => args[key] },
    },
    useDisclosure: disclosure(false),
    t: translated,
  })
  assert.equal(findAllElements(fast, element => element.props.className === 'agy-subagent-card__duration').length, 0)
})

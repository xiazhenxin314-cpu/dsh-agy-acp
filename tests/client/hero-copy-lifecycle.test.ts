/**
 * Hero copy lifecycle: the MutationObserver-driven resync must never re-enter the
 * center-out animation. Regression for the 3182/3080 freeze: a host mutation inside the
 * collapse window restarted the animation, whose caret churn re-armed the observer and
 * starved the microtask queue (renderer hang: no rAF, no timers, no paint).
 *
 * Every scenario runs in a child process with a hard timeout, so an unfixed source fails
 * an assertion instead of hanging the test runner.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const SELF = fileURLToPath(import.meta.url)
const FLAG = '--scenario'
const childMode = process.argv.includes(FLAG)
const TITLE = '赛博小夏在反重力环境与大冰共同探索智能的边界~'
const BADGE = '正在返回地球'
const NATIVE_TITLE = 'Native Hero'
const NATIVE_BADGE = 'native-badge'
const CHILD_TIMEOUT_MS = 8000

async function runScenario(name) {
  const { Window } = await import('happy-dom')
  const win = new Window({ url: 'http://localhost/' })
  const def = (k, v) => Object.defineProperty(globalThis, k, { configurable: true, writable: true, value: v })
  const globals = {
    window: win, document: win.document, navigator: win.navigator,
    HTMLElement: win.HTMLElement, Element: win.Element, Node: win.Node,
    MutationObserver: win.MutationObserver, getComputedStyle: win.getComputedStyle.bind(win),
    requestAnimationFrame: win.requestAnimationFrame.bind(win),
    cancelAnimationFrame: win.cancelAnimationFrame.bind(win),
    IS_REACT_ACT_ENVIRONMENT: false,
  }
  for (const [k, v] of Object.entries(globals)) def(k, v)
  const mm = () => ({
    matches: false, media: '', addEventListener() {}, removeEventListener() {},
    addListener() {}, removeListener() {}, dispatchEvent() { return false },
  })
  def('matchMedia', mm)
  win.matchMedia = mm
  // happy-dom reports a zero rect; the collapse/expand math needs a real width.
  Object.defineProperty(win.Element.prototype, 'getBoundingClientRect', {
    configurable: true,
    value() {
      return { x: 0, y: 0, top: 0, left: 0, width: 720, height: 360, right: 720, bottom: 360, toJSON() {} }
    },
  })

  const React = (await import('react')).default
  const { createRoot } = await import('react-dom/client')
  const { useHeroCopySync } = await import('../../src/client/features/hero-custom/useHeroCopySync.ts')

  function Harness(props) {
    const ref = React.useRef(null)
    useHeroCopySync(ref, props.family, props.title, props.badge, props.staticMode, 'gemini-optical', true)
    React.useEffect(() => { document.body.dataset.copyEffect = `${props.family}:${props.staticMode}` }, [props.family, props.staticMode])
    return React.createElement('span', { ref, className: 'mark' })
  }

  document.body.innerHTML = name === 'caret-linger-preserves-badge'
    ? [
        '<div data-conversation-content data-content-phase="hero">',
        '  <div class="hero-row">',
        '    <div class="hitbox"><div data-slot="conversation.hero.brand.mark" id="slot"></div></div>',
        '    <div class="title-group">',
        '      <span id="title">' + NATIVE_TITLE + '</span>',
        '      <span id="badge">' + NATIVE_BADGE + '</span>',
        '    </div>',
        '  </div>',
        '  <div id="messages"></div>',
        '</div>',
      ].join('')
    : [
        '<div data-conversation-content data-content-phase="hero">',
        '  <div class="copy-group">',
        '    <div data-slot="conversation.hero.brand.mark" id="slot"></div>',
        '    <span id="title">' + NATIVE_TITLE + '</span>',
        '    <span id="badge">' + NATIVE_BADGE + '</span>',
        '  </div>',
        '  <div id="messages"></div>',
        '</div>',
      ].join('')

  const root = createRoot(document.getElementById('slot'))
  const render = (over) => root.render(React.createElement(Harness, {
    family: 'agy-acp', staticMode: false, title: TITLE, badge: BADGE, ...over,
  }))
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const titleEl = () => document.getElementById('title')
  const badgeEl = () => document.getElementById('badge')
  const text = () => titleEl().textContent
  const badgeText = () => badgeEl().textContent
  const carets = () => document.querySelectorAll('.agy-acp-hero-caret').length
  const waitFor = async (pred, ms = 1600) => {
    const started = Date.now()
    while (Date.now() - started < ms) { if (pred()) return true; await sleep(10) }
    return pred()
  }
  const ready = async (pred, message) => assert.equal(await waitFor(pred), true, message)

  if (name === 'collapse-window-mutation') {
    render({})
    await ready(() => carets() > 0, 'collapse animation is armed')
    console.log('STEP:armed carets=' + carets())
    titleEl().textContent = NATIVE_TITLE // external characterData write
    const committed = await waitFor(() => text() === TITLE)
    console.log('STEP:committed=' + committed)
    assert.equal(committed, true, 'in-flight animation must still commit the custom copy')
  }

  if (name === 'agy-switch-mutation') {
    render({ family: 'dsh' })
    await ready(() => document.body.dataset.copyEffect === 'dsh:false', 'DSH effect is installed')
    console.log('STEP:dsh carets=' + carets())
    render({ family: 'agy-acp' }) // observer + custom copy arm on the same commit
    await ready(() => carets() > 0, 'AGY animation is armed')
    document.getElementById('messages').appendChild(document.createTextNode('stream'))
    const committed = await waitFor(() => text() === TITLE)
    console.log('STEP:committed=' + committed)
    assert.equal(committed, true, 'engine switch must stay responsive')
  }

  if (name === 'static-resume-mutation') {
    render({ staticMode: true })
    await ready(() => text() === TITLE, 'static copy is applied')
    console.log('STEP:static carets=' + carets() + ' title=' + JSON.stringify(text()))
    render({ staticMode: false })
    await ready(() => document.body.dataset.copyEffect === 'agy-acp:false', 'motion effect is installed')
    titleEl().textContent = NATIVE_TITLE
    const committed = await waitFor(() => text() === TITLE)
    console.log('STEP:committed=' + committed)
    assert.equal(committed, true, '0-GPU resume must stay responsive')
  }

  if (name === 'static-instant-and-cleanup') {
    render({ staticMode: true })
    await ready(() => text() === TITLE, 'static effect has committed')
    assert.equal(text(), TITLE, 'static mode commits the custom copy without animating')
    assert.equal(carets(), 0, 'static mode never mounts the floating caret')
    root.unmount()
    await sleep(30)
    assert.equal(text(), NATIVE_TITLE, 'unmount restores the native copy')
    titleEl().textContent = 'changed-after-unmount'
    await sleep(50)
    assert.equal(text(), 'changed-after-unmount', 'observer is disconnected after unmount')
    console.log('STEP:cleanup-ok')
  }

  if (name === 'caret-removed-during-expand') {
    render({})
    await ready(() => text() === TITLE && Boolean(titleEl().style.width) && carets() > 0, 'expand phase is armed')
    document.querySelector('.agy-acp-hero-caret').remove()
    titleEl().textContent = NATIVE_TITLE
    assert.equal(await waitFor(() => text() === TITLE), true, 'a deferred rewrite must not depend on a later caret removal')
    root.unmount()
    assert.equal(carets(), 0)
  }

  if (name === 'caret-linger-preserves-badge') {
    render({})
    // Wait for expand to finish while the floating caret is still lingering as lastElementChild of .title-group.
    await ready(
      () => text() === TITLE
        && badgeText() === BADGE
        && titleEl().style.width === ''
        && carets() > 0
        && document.querySelector('.title-group')?.lastElementChild?.classList.contains('agy-acp-hero-caret'),
      'caret linger window reached with caret appended to .title-group',
    )
    // Trigger an external host rewrite during the caret linger window so findHeroCopyAnchor re-runs.
    badgeEl().textContent = NATIVE_BADGE
    await ready(() => badgeText() === BADGE, 'resync during caret linger must keep badgeSpan and restore custom badge')
    assert.equal(badgeEl().dataset.agyHeroRole, 'badge')
    assert.equal(badgeEl().dataset.agyCustomApplied, 'true')
    await ready(() => carets() === 0, 'floating caret eventually cleans up')
    root.unmount()
    await sleep(30)
    assert.equal(text(), NATIVE_TITLE, 'unmount restores native title')
    assert.equal(badgeText(), NATIVE_BADGE, 'unmount restores native badge without leaking custom copy')
    assert.equal(badgeEl().dataset.agyHeroRole, undefined)
    assert.equal(badgeEl().dataset.agyCustomApplied, undefined)
    console.log('STEP:badge-linger-ok')
  }

  console.log('RESULT=ok')
}

if (childMode) {
  const name = process.argv[process.argv.indexOf(FLAG) + 1]
  await runScenario(name)
  process.exit(0)
}

const runChild = (name) => {
  const child = spawnSync(process.execPath, ['--experimental-strip-types', SELF, FLAG, name], {
    timeout: CHILD_TIMEOUT_MS,
    encoding: 'utf8',
    cwd: fileURLToPath(new URL('../..', import.meta.url)),
  })
  return {
    name,
    code: child.status,
    timedOut: child.signal === 'SIGTERM' || child.error?.code === 'ETIMEDOUT',
    out: (child.stdout ?? '') + (child.stderr ?? ''),
  }
}

function assertResponsive(name, marker) {
  const run = runChild(name)
  assert.equal(run.timedOut, false, `${name}: event loop starved, microtask loop never yields (killed after ${CHILD_TIMEOUT_MS}ms)`)
  assert.equal(run.code, 0, `${name}: child exited ${run.code}\n${run.out.slice(-900)}`)
  assert.match(run.out, marker)
}

test('hero copy: a host mutation inside the collapse window does not freeze the loop', () => {
  assertResponsive('collapse-window-mutation', /RESULT=ok/)
})

test('hero copy: switching to AGY then mutating the conversation stays responsive', () => {
  assertResponsive('agy-switch-mutation', /RESULT=ok/)
})

test('hero copy: leaving 0-GPU static mode stays responsive under a mutation', () => {
  assertResponsive('static-resume-mutation', /RESULT=ok/)
})

test('hero copy: static copy commits instantly and the effect cleans up on unmount', () => {
  assertResponsive('static-instant-and-cleanup', /STEP:cleanup-ok/)
})

test('hero copy: expand-period host rewrite survives a missing caret', () => {
  assertResponsive('caret-removed-during-expand', /RESULT=ok/)
})

test('hero copy: resync during caret linger preserves badgeSpan in .title-group and restores on unmount', () => {
  assertResponsive('caret-linger-preserves-badge', /STEP:badge-linger-ok/)
})

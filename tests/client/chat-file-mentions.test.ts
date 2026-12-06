import assert from 'node:assert/strict'
import test from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import { registerChatFileMentions, type ChatFileMentionsService } from '../../src/client/features/chat-file-mentions/register.ts'

test('assistant file mentions compose with another wrapper under strict Cordis service access', () => {
  const owner = { openFile() {} }
  const menu = { tabIndex: 0 }
  const getTriggerProps = () => menu
  const stock = { open() {}, label: 'stock' }
  let failForClosing = false
  let sessions: unknown = { list: { getSnapshot: () => ({ byId: { selected: { cwd: '/repo' } } }) } }
  const service: ChatFileMentionsService = {
    forClosing(_owner, _id, getProps) {
      assert.equal(this, service)
      assert.equal(getProps, getTriggerProps)
      if (failForClosing) throw new Error('stock wrapper unavailable')
      return { resolve(value) {
        if (value === 'error') throw new Error('stock lookup unavailable')
        return value === 'stock' ? stock : undefined
      } }
    },
  }
  let dispose: (() => void) | undefined
  const ctx = new Proxy({
    get(key: string) { return key === 'sessions' ? sessions : undefined },
    inject(keys: string[], setup: (scope: unknown) => void) {
      assert.equal(this, ctx)
      assert.deepEqual(keys, ['chatFileMentions'])
      setup({ get: () => service, effect: (attach: () => () => void) => { dispose = attach() } })
    },
  }, {
    get(target, key, receiver) {
      if (key === 'sessions') throw new Error('cannot get property "sessions" without inject')
      return Reflect.get(target, key, receiver)
    },
  })
  registerChatFileMentions(ctx as unknown as Context)
  const agyWrapper = service.forClosing
  // A second wrapper forwards the stock callback and retains the first wrapper on disposal.
  service.forClosing = function (...args) { return agyWrapper.apply(this, args) }

  const resolver = service.forClosing(owner, 'selected', getTriggerProps)!
  assert.equal(resolver.resolve('stock'), stock)
  assert.equal(resolver.resolve('src/file.ts')?.label, '/repo/src/file.ts')
  assert.equal(resolver.resolve('src/file.ts')?.contextMenuProps, menu)
  assert.equal(resolver.resolve('error'), undefined)
  sessions = undefined
  assert.equal(service.forClosing(owner, 'selected', getTriggerProps)?.resolve('src/file.ts'), undefined)
  sessions = { list: { getSnapshot() { throw new Error('session store unavailable') } } }
  assert.equal(service.forClosing(owner, 'selected', getTriggerProps)?.resolve('stock'), stock)
  failForClosing = true
  assert.equal(service.forClosing(owner, 'selected', getTriggerProps), undefined)
  const outerWrapper = service.forClosing
  dispose?.()
  assert.equal(service.forClosing, outerWrapper)
  failForClosing = false
  assert.equal(service.forClosing(owner, 'selected', getTriggerProps)?.resolve('stock'), stock)
})

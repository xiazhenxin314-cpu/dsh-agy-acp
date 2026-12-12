/** Cordis's per-call SessionController context stays on the original receiver. */
import type { Context } from '@deepseek-ai/cordis'
import type { SessionController } from '@deepseek-ai/dsh-api-session-controller'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { AGY_PROVIDER_ID } from '../../shared/constants.js'
import type { AcpSessionStore } from '../acp/session-store.js'
import { stateWithTurn } from '../gate/engine-control.js'
import { isAgyMirrorChildId } from '../workbench/subagent-mirror.js'
import type { AcpAgentDriver } from './acp-agent-driver.js'

const MIRROR_READ_ONLY_MSG = 'This Antigravity subagent session is a read-only mirror; send follow-ups to the parent session.'

export function installAcpAgentDriver(
  ctx: Context,
  driver: AcpAgentDriver,
  store: AcpSessionStore,
  strict: boolean,
  isMirrorChild: (sessionId: string) => boolean = isAgyMirrorChildId,
): () => void {
  const controller = ctx.sessionController
  const { prompt, cancel, selectModel, updateQueue } = controller
  const rejectBusy = (reason: string): never => { throw new RemoteError('session/agent-busy', reason, { reason }) }
  const rejectReadOnlyMirror = (): never => {
    throw new RemoteError('session/agent-busy', MIRROR_READ_ONLY_MSG, { reason: 'read-only-mirror' })
  }
  // Uninstalling must hand the host back even while a page still holds this
  // controller: a torn-down instance owns a closed store, so it steps aside
  // instead of failing every later prompt or model selection.
  let uninstalled = false
  const wrappedPrompt: SessionController['prompt'] = async function (this: SessionController, request, signal) {
    signal.throwIfAborted()
    if (uninstalled) return prompt.call(this, request, signal)
    if (isMirrorChild(request.sessionId)) return rejectReadOnlyMirror()
    if (store.isChanging(request.sessionId)) {
      await store.waitForPendingChange?.(request.sessionId, signal)
      signal?.throwIfAborted?.()
      if (uninstalled) return prompt.call(this, request, signal)
      if (store.isChanging(request.sessionId)) return rejectBusy('Engine selection is in progress.')
    }
    const result = await this.resolveAgent(request.sessionId)
    if (uninstalled) return prompt.call(this, request, signal)
    if ('error' in result) throw result.error
    await store.hydrateEngine(result.agent.session)
    signal.throwIfAborted()
    if (uninstalled) return prompt.call(this, request, signal)
    driver.watchAgent(result.agent)
    if (store.isChanging(request.sessionId)) {
      await store.waitForPendingChange?.(request.sessionId, signal)
      signal?.throwIfAborted?.()
      if (uninstalled) return prompt.call(this, request, signal)
      if (store.isChanging(request.sessionId)) return rejectBusy('Engine selection is in progress.')
    }
    if (driver.isAgySession(result.agent)) return driver.admitPrompt(result.agent, request, signal, this.ctx.invocation)
    const currentModel = result.agent.model?.current?.()
    if (currentModel?.provider === AGY_PROVIDER_ID) {
      throw new RemoteError(
        'session/model-unavailable',
        'This DSH session still has an Antigravity model selected; switch to a DSH model before sending a prompt.',
        { provider: currentModel.provider, model: currentModel.model },
      )
    }
    return prompt.call(this, request, signal)
  }
  const wrappedCancel: SessionController['cancel'] = function (this: SessionController, request) {
    return !uninstalled && driver.cancelSession(request.sessionId) ? { accepted: true } : cancel.call(this, request)
  }
  const wrappedSelect: SessionController['selectModel'] = async function (this: SessionController, request) {
    if (uninstalled) return selectModel.call(this, request)
    if (isMirrorChild(request.sessionId)) return rejectReadOnlyMirror()
    if (store.isChanging(request.sessionId)) return rejectBusy('Engine selection is in progress.')
    const result = await this.resolveAgent(request.sessionId)
    if (uninstalled) return selectModel.call(this, request)
    if ('error' in result) throw result.error
    const assertDshSelectable = () => {
      const state = stateWithTurn(ctx, store, result.agent)
      if (request.provider === AGY_PROVIDER_ID || state.family === AGY_PROVIDER_ID) {
        throw new RemoteError('session/model-unavailable', 'This session uses the Antigravity engine; choose its model in the Antigravity picker next to the composer.', {
          provider: request.provider, model: request.model,
        })
      }
      if (strict && (state.turnStarted || driver.isActive(result.agent))) {
        throw new RemoteError('session/model-unavailable', 'The session model is locked after the first turn.', {
          provider: request.provider, model: request.model,
        })
      }
    }
    if (!strict && (result.agent.status === 'running' || driver.isActive(result.agent))) {
      if (store.isChanging(request.sessionId)) return rejectBusy('Engine selection is in progress.')
      assertDshSelectable()
      return selectModel.call(this, request)
    }
    return store.mutateEngine(request.sessionId, async () => {
      assertDshSelectable()
      return selectModel.call(this, request)
    })
  }
  const wrappedUpdateQueue: SessionController['updateQueue'] = async function (this: SessionController, request) {
    if (uninstalled) return updateQueue.call(this, request)
    if (isMirrorChild(request.sessionId)) return rejectReadOnlyMirror()
    // A live Agent wins over resolveAgent(), mirroring native updateQueue(): the
    // resolver reports every subagent-owned Session as session/agent-busy, so a
    // running continuable DSH subagent could never reach its own inbox. Native
    // code below re-applies the ownership policy for non-continuable children.
    const live = (ctx as unknown as { agents?: { get?(id: string): Agent | undefined } }).agents?.get?.(request.sessionId)
    const found = live !== undefined ? { agent: live } : await this.resolveAgent(request.sessionId)
    if (uninstalled) return updateQueue.call(this, request)
    if ('error' in found) {
      if (found.error.code !== 'session/not-found') throw found.error
      throw new RemoteError('session/queue-item-not-found', 'queued item is no longer pending', { itemId: request.itemId })
    }
    await store.hydrateEngine(found.agent.session)
    if (uninstalled) return updateQueue.call(this, request)
    if (driver.isAgySession(found.agent)) return driver.updateQueue(found.agent, request)
    return updateQueue.call(this, request)
  }
  controller.prompt = wrappedPrompt
  controller.cancel = wrappedCancel
  controller.selectModel = wrappedSelect
  if (typeof updateQueue === 'function') controller.updateQueue = wrappedUpdateQueue
  return () => {
    uninstalled = true
    // Restore the saved face when this instance is still the outermost layer;
    // an inner layer just goes inert, and its inert wrapper forwards to the
    // host method it captured, never to a closed store.
    if (controller.prompt === wrappedPrompt) controller.prompt = prompt
    if (controller.cancel === wrappedCancel) controller.cancel = cancel
    if (controller.selectModel === wrappedSelect) controller.selectModel = selectModel
    if (controller.updateQueue === wrappedUpdateQueue) controller.updateQueue = updateQueue
  }
}

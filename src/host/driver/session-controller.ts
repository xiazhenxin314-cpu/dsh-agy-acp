/** Cordis's per-call SessionController context stays on the original receiver. */
import type { Context } from '@deepseek-ai/cordis'
import type { SessionController } from '@deepseek-ai/dsh-api-session-controller'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import type { AcpSessionStore } from '../acp/session-store.js'
import { stateWithTurn } from '../gate/engine-control.js'
import type { AcpAgentDriver } from './acp-agent-driver.js'

export function installAcpAgentDriver(ctx: Context, driver: AcpAgentDriver, store: AcpSessionStore, strict: boolean): () => void {
  const controller = ctx.sessionController
  const { prompt, cancel, selectModel } = controller
  const rejectBusy = (reason: string): never => { throw new RemoteError('session/agent-busy', reason, { reason }) }
  const wrappedPrompt: SessionController['prompt'] = async function (this: SessionController, request, signal) {
    signal.throwIfAborted()
    if (store.isChanging(request.sessionId)) return rejectBusy('Engine selection is in progress.')
    const result = await this.resolveAgent(request.sessionId)
    if ('error' in result) throw result.error
    await store.hydrateEngine(result.agent.session)
    signal.throwIfAborted()
    driver.watchAgent(result.agent)
    if (store.isChanging(request.sessionId)) return rejectBusy('Engine selection is in progress.')
    if (driver.isAgySession(result.agent)) return driver.admitPrompt(result.agent, request, signal, this.ctx.invocation)
    return prompt.call(this, request, signal)
  }
  const wrappedCancel: SessionController['cancel'] = function (this: SessionController, request) {
    return driver.cancelSession(request.sessionId) ? { accepted: true } : cancel.call(this, request)
  }
  const wrappedSelect: SessionController['selectModel'] = async function (this: SessionController, request) {
    if (store.isChanging(request.sessionId)) return rejectBusy('Engine selection is in progress.')
    const result = await this.resolveAgent(request.sessionId)
    if ('error' in result) throw result.error
    return store.mutateEngine(request.sessionId, async () => {
      const state = stateWithTurn(ctx, store, result.agent)
      if (request.provider === 'agy-acp' || state.family === 'agy-acp') {
        throw new RemoteError('session/model-unavailable', 'This session uses the Antigravity engine; choose its model in the Antigravity picker next to the composer.', {
          provider: request.provider, model: request.model,
        })
      }
      if (strict && (state.turnStarted || driver.isActive(result.agent))) {
        throw new RemoteError('session/model-unavailable', 'The session model is locked after the first turn.', {
          provider: request.provider, model: request.model,
        })
      }
      return selectModel.call(this, request)
    })
  }
  controller.prompt = wrappedPrompt
  controller.cancel = wrappedCancel
  controller.selectModel = wrappedSelect
  return () => {
    if (controller.prompt === wrappedPrompt) controller.prompt = prompt
    if (controller.cancel === wrappedCancel) controller.cancel = cancel
    if (controller.selectModel === wrappedSelect) controller.selectModel = selectModel
  }
}

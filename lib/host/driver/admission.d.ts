/**
 * DSH command admission for one standalone ACP (AGY) turn.
 *
 * The standalone driver never runs DSH's `ReactLoopAgent` prompt path, so it cannot
 * rely on `ctx.llm` or on the native loop to admit a browser prompt. This module
 * reimplements exactly the admission the pinned Session Controller performs in
 * `SessionCommandController.prompt` (`@deepseek-ai/dsh-api-session-controller`
 * 0.2.3-alpha.3):
 *
 * 1. validate prompt content the way `hasPromptContent` does, and refuse an empty
 *    prompt instead of turning it into a fake `Continue.` turn;
 * 2. canonicalize `clientTimeZone` the way `canonicalClientTimeZone` does;
 * 3. build the `user` message source with `rpcId`, caller `principal`, and zone,
 *    so the durable `user/message` event keeps the same retry/dedupe identity;
 * 4. resolve staged file-upload receipts (read), admit images through the real
 *    attachment service (admit), bind receipts to this request (bind), and leave
 *    commit/rollback to the driver's turn outcome (commit / retire by observation);
 * 5. convert the admitted content into ACP prompt blocks without inventing file
 *    references: files become the same bounded handle text DSH's own request
 *    assembly produces, and a host path appears only when the attachment service
 *    supplies one.
 *
 * The matching acceptance recovery (does a retried prompt id already own a turn?)
 * lives in `./admission-acceptance`, so both halves of that contract stay one module
 * apart instead of one file over budget.
 *
 * @module host/driver/admission
 */
import type { ContentBlock as AcpContentBlock } from '@agentclientprotocol/sdk';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { SessionPromptRequest } from '@deepseek-ai/dsh-api-session-controller';
import { type UserMessage } from '@deepseek-ai/dsh-llm';
import { type RemoteInvocation } from '@deepseek-ai/dsh-typert-protocol';
/**
 * One admitted prompt: the durable DSH user message plus the ACP blocks that carry
 * it to the agent. The driver holds this with `using`; `commit()` keeps the staged
 * upload bindings after the turn is accepted, and disposal restores them otherwise.
 */
export interface PreparedAdmission {
    readonly message: UserMessage;
    readonly latestAcpBlocks: AcpContentBlock[];
    commit(): void;
    [Symbol.dispose](): void;
}
/**
 * Admit one browser prompt for a standalone ACP turn.
 * Mirrors the pinned Session Controller's `prompt` admission (validate → resolve
 * receipts → admit attachments → build the `user` source → bind receipts) without
 * the parts that belong to DSH's native loop: no model-modality check (the ACP
 * agent's own capabilities are validated during the turn) and no empty-prompt
 * continuation. The returned handle is disposed unless the driver commits it.
 * @param ctx - Host context carrying `fileUploads`, `attachments`, and `agents`.
 * @param agent - receiving Agent; receipts resolve for its exact Session.
 * @param request - submitted prompt identity and content.
 * @param signal - admission cancellation.
 * @param invocation - `ctx.invocation` of the originating Remote call, for the caller principal.
 * @returns the prepared admission.
 */
export declare function prepareAcpAdmission(ctx: Context, agent: Agent, request: SessionPromptRequest, signal: AbortSignal, invocation?: RemoteInvocation): Promise<PreparedAdmission>;
/**
 * Prepare an already command-admitted user message for a standalone ACP turn.
 * Command surfaces create their own durable user messages, so nothing is resolved,
 * admitted, or bound here: the message is already the receipt, and no staged upload
 * belongs to it. Only the ACP projection is derived, through the same attachment
 * conversions the prompt path uses.
 * @param ctx - Host context carrying `attachments`.
 * @param agent - receiving Agent (kept in the contract so both entry points read alike).
 * @param message - already admitted user message.
 * @param signal - admission cancellation.
 * @returns the prepared admission, whose commit is a no-op.
 */
export declare function prepareAcpMessage(ctx: Context, agent: Agent, message: UserMessage, signal: AbortSignal): Promise<PreparedAdmission>;

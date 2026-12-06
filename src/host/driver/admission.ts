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

import { Buffer } from 'node:buffer'
import type { ContentBlock as AcpContentBlock } from '@agentclientprotocol/sdk'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionPromptRequest } from '@deepseek-ai/dsh-api-session-controller'
import {
  createUserMessage,
  fileHandleText,
  textOnlyImageText,
  type ContentBlock as DshContentBlock,
  type MessageSource,
  type UserMessage,
} from '@deepseek-ai/dsh-llm'
import { RemoteError, principalOf, type RemoteInvocation } from '@deepseek-ai/dsh-typert-protocol'
import { isTurnLeftOpen } from './driver-native-events.js'

/** The one refusal a Session whose earlier ACP turn was left open receives. */
const TURN_LEFT_OPEN = 'The previous Antigravity turn ended without a durable turn/end. This session cannot run more Antigravity turns until it is reloaded.'

/**
 * Refuse admission for a Session whose last ACP turn tail is still open.
 *
 * The pinned reader retains and repairs an open tail, but this process cannot append
 * onto it: a `turn/start` would not match the still-open turn. The refusal comes after
 * cancellation so a cancelled command keeps its cancel semantics.
 * @param agent - receiving Agent.
 */
function assertTurnClosed(agent: Agent): void {
  if (!isTurnLeftOpen(agent.session)) return
  throw new RemoteError('gateway/internal', TURN_LEFT_OPEN, {})
}

/**
 * Read one optional Cordis service from `ctx` without triggering the
 * `cannot get property ... without inject` failure, and without assuming a real
 * service container. Mirrors `getOptionalService` in `../service-lookup.ts`; it is
 * inlined so this seam stays free of repo-relative imports and can be exercised
 * directly from `tests/` with `--experimental-strip-types`.
 */
function optionalService<T>(ctx: unknown, name: string): T | undefined {
  if (!ctx || typeof ctx !== 'object') return undefined
  const withGet = ctx as { get?: (key: string) => unknown }
  if (typeof withGet.get === 'function') {
    try {
      return withGet.get(name) as T | undefined
    } catch {
      return undefined
    }
  }
  return (ctx as Record<string, unknown>)[name] as T | undefined
}

/**
 * Structural face of `ctx.attachments` (`AttachmentStore`), limited to the three
 * members admission consumes. Methods are invoked with the service as receiver,
 * because the real store implements them on its prototype.
 */
interface AttachmentsLike {
  admitPromptContent?(content: readonly unknown[]): Promise<readonly DshContentBlock[]>
  readImage?(ref: unknown, signal?: AbortSignal): Promise<{
    readonly ref?: { readonly mediaType?: string } | undefined
    readonly data: Uint8Array
  }>
  fileHostPath?(ref: unknown): string | undefined
}

/** Structural face of one staged upload (`StagedAttachment`). */
interface StagedAttachmentLike {
  readonly type?: string
  readonly attachment?: unknown
  readonly encodedBytes?: number
}

/** Structural face of `PromptFileBinding` from `@deepseek-ai/dsh-file-upload`. */
interface PromptFileBindingLike {
  commit?(): void
  [Symbol.dispose]?(): void
}

/** Structural face of `ctx.fileUploads` (`FileUploads`), limited to admission's read/bind seam. */
interface FileUploadsLike {
  resolve?(agent: Agent, receiptId: unknown): StagedAttachmentLike | undefined
  bindPrompt?(agent: Agent, receiptIds: readonly unknown[], requestId: string): PromptFileBindingLike
}

/**
 * One admitted prompt: the durable DSH user message plus the ACP blocks that carry
 * it to the agent. The driver holds this with `using`; `commit()` keeps the staged
 * upload bindings after the turn is accepted, and disposal restores them otherwise.
 */
export interface PreparedAdmission {
  readonly message: UserMessage
  readonly latestAcpBlocks: AcpContentBlock[]
  commit(): void
  [Symbol.dispose](): void
}

/** Strict wire-boundary zone profile: `UTC` or an IANA `Area/Location` name. */
const IANA_TIME_ZONE = /^[A-Za-z][A-Za-z0-9_+.-]*(?:\/[A-Za-z0-9_+.-]+)+$/

/**
 * Validate and canonicalize one caller-supplied zone at the wire boundary.
 * Mirrors `canonicalClientTimeZone` from `@deepseek-ai/dsh-util-time` (blank,
 * padded, non-`Area/Location`, and platform-unknown names are refused; the answer
 * is `Intl`'s canonical name) because a stored zone must compare equal to the zone
 * a later reader derives. Kept local so the plugin gains no direct dependency.
 * @param value - the caller's reported zone name.
 * @returns the canonical zone, or `undefined` when the name is unusable.
 */
function canonicalClientTimeZone(value: string): string | undefined {
  if (value.length === 0) return undefined
  if (value.trim() !== value) return undefined
  if (value !== 'UTC' && !IANA_TIME_ZONE.test(value)) return undefined
  let canonical: string
  try {
    canonical = new Intl.DateTimeFormat('en-US', { timeZone: value }).resolvedOptions().timeZone
  } catch {
    // Intl rejects a well-formed name the platform's IANA data does not know.
    return undefined
  }
  if (canonical !== 'UTC' && !IANA_TIME_ZONE.test(canonical)) return undefined
  return canonical
}

/** One owner-side business refusal, carried as the same Remote code the native path throws. */
function badRequest(message: string): RemoteError {
  return new RemoteError('gateway/bad-request', message, {})
}

/** One refused attachment, carried as the same Remote code the native path throws. */
function attachmentInvalid(message: string, reason: string): RemoteError {
  return new RemoteError('session/attachment-invalid', message, { reason })
}

/**
 * Refuse prompt content that could not start a real standalone ACP turn.
 * ACP has no continuation turn unless the agent itself offers one, so an empty
 * submission is refused here instead of becoming a fabricated `Continue.`; the
 * whitespace rule is the Controller's own `hasPromptContent` contract, verbatim.
 * @param content - browser-submitted prompt parts.
 */
function assertPromptContent(content: SessionPromptRequest['content']): void {
  if (content.length === 0) {
    throw badRequest('An ACP turn requires prompt content; an empty prompt cannot continue a standalone ACP session.')
  }
  if (!content.some(part => part.type !== 'text' || part.text.trim().length > 0)) {
    throw badRequest('prompt content must include non-whitespace text or an attachment')
  }
}

/**
 * Replace each file part with the file or image its staged receipt names.
 * A receipt is meaningful only for the Agent's exact Session, so an unknown or
 * foreign receipt is refused rather than forwarded as a spoofable reference.
 * @param content - prompt parts in message order.
 * @param staged - resolve one receipt for the receiving Agent.
 * @returns admission parts (`AttachmentAdmissionPart`) and the distinct bound receipts.
 */
function resolvePromptFileReceipts(
  content: SessionPromptRequest['content'],
  staged: (receiptId: unknown) => StagedAttachmentLike | undefined,
): { readonly parts: unknown[]; readonly receiptIds: unknown[] } {
  const receiptIds: unknown[] = []
  const seen = new Set<unknown>()
  const parts = content.map((part): unknown => {
    if (part.type !== 'file') return part
    const attachment = staged(part.receiptId)
    if (attachment === undefined || attachment.attachment === undefined) {
      throw attachmentInvalid('File was not uploaded for this session.', 'FILE_NOT_STAGED')
    }
    if (!seen.has(part.receiptId)) {
      seen.add(part.receiptId)
      receiptIds.push(part.receiptId)
    }
    return attachment
  })
  return { parts, receiptIds }
}

/**
 * Read the absolute host path the attachment service offers for one file, if any.
 * The path is optional: a store that keeps files content-addressed without a
 * readable location answers `undefined`, and the handle text then says so.
 * @param attachments - attachment service, when present.
 * @param ref - durable file reference from admitted content.
 * @returns the service-supplied path, or `undefined`.
 */
function hostPathOf(attachments: AttachmentsLike | undefined, ref: unknown): string | undefined {
  if (typeof attachments?.fileHostPath !== 'function') return undefined
  try {
    return attachments.fileHostPath.call(attachments, ref)
  } catch {
    // A malformed durable reference degrades to the no-path handle, never fails the turn.
    return undefined
  }
}

/**
 * Convert one admitted image occurrence into an ACP block.
 * An offloaded occurrence keeps DSH's own text placeholder (the durable surface
 * fact every route honours); otherwise the bytes are read from the attachment
 * service and inlined as base64, so the agent sees the real upload. A read that
 * cannot produce bytes fails admission: silently dropping an image would be lossy.
 * @param attachments - attachment service owning the bytes.
 * @param block - admitted image block.
 * @param signal - admission cancellation.
 * @returns the ACP image block or its stable placeholder text.
 */
async function imageAcpBlock(
  attachments: AttachmentsLike | undefined,
  block: Extract<DshContentBlock, { type: 'image' }>,
  signal: AbortSignal,
): Promise<AcpContentBlock> {
  if (block.offloaded === true) return { type: 'text', text: textOnlyImageText(block.attachment) }
  if (typeof attachments?.readImage !== 'function') {
    throw attachmentInvalid('Image attachments cannot be transferred to the ACP agent in this environment.', 'IMAGE_TRANSFER_UNAVAILABLE')
  }
  let stored: { readonly ref?: { readonly mediaType?: string } | undefined; readonly data: Uint8Array }
  try {
    stored = await attachments.readImage.call(attachments, block.attachment, signal)
  } catch (error: unknown) {
    throw attachmentInvalid('Image attachment could not be read: ' + String(error), 'IMAGE_UNREADABLE')
  }
  if (!(stored.data instanceof Uint8Array) || stored.data.byteLength === 0) {
    throw attachmentInvalid('Image attachment has no readable bytes.', 'IMAGE_UNREADABLE')
  }
  return {
    type: 'image',
    data: Buffer.from(stored.data).toString('base64'),
    mimeType: stored.ref?.mediaType ?? block.attachment.mediaType,
  }
}

/**
 * Convert admitted DSH content into ACP prompt blocks in message order.
 * Files receive no native ACP content type, so each becomes exactly the bounded
 * handle text DSH request assembly produces (`fileHandleText`): name, byte size,
 * digest, and a read-only path only when the attachment service supplies one.
 * Nothing here cites a path, URI, or attachment the services did not return.
 * @param attachments - attachment service, when present.
 * @param content - admitted prompt content in message order.
 * @param signal - admission cancellation.
 * @returns ACP content blocks; empty text parts contribute nothing.
 */
async function toAcpBlocks(
  attachments: AttachmentsLike | undefined,
  content: readonly DshContentBlock[],
  signal: AbortSignal,
): Promise<AcpContentBlock[]> {
  const blocks: AcpContentBlock[] = []
  for (const block of content) {
    if (block.type === 'text') {
      if (block.text.length > 0) blocks.push({ type: 'text', text: block.text })
      continue
    }
    if (block.type === 'image') {
      blocks.push(await imageAcpBlock(attachments, block, signal))
      continue
    }
    if (block.type === 'file') {
      blocks.push({ type: 'text', text: fileHandleText(block.attachment, hostPathOf(attachments, block.attachment)) })
      continue
    }
    throw badRequest('content block of type ' + block.type + ' cannot be carried by an ACP prompt')
  }
  return blocks
}

/**
 * Build the settled-once admission handle the driver holds with `using`.
 * `commit()` keeps the staged upload bindings once the turn is accepted; disposal
 * restores every prior binding, so a refused or aborted turn never consumes an upload.
 * @param message - admitted durable user message.
 * @param latestAcpBlocks - ACP prompt blocks for this turn.
 * @param binding - staged receipt binding from the upload service, when one was made.
 * @returns the admission handle.
 */
function createPrepared(
  message: UserMessage,
  latestAcpBlocks: AcpContentBlock[],
  binding: PromptFileBindingLike | undefined,
): PreparedAdmission {
  let settled = false
  return {
    message,
    latestAcpBlocks,
    commit(): void {
      if (settled) return
      settled = true
      binding?.commit?.()
    },
    [Symbol.dispose](): void {
      if (settled) return
      settled = true
      try {
        binding?.[Symbol.dispose]?.()
      } catch {
        // Receipt rollback is best-effort: disposal must not throw over a failed turn.
      }
    },
  }
}

/**
 * Refuse admission aimed at an Agent that is no longer the live one.
 * The Controller performs the same identity check before delivering a prompt, so
 * receipts and messages are never attached to a disposed Session.
 * @param ctx - Host context, for the Agent registry when it is present.
 * @param agent - receiving Agent.
 */
function assertLiveAgent(ctx: Context, agent: Agent): void {
  const agents = optionalService<{ get?(sessionId: string): unknown }>(ctx, 'agents')
  if (typeof agents?.get !== 'function') return
  if (agents.get.call(agents, agent.id) === agent) return
  throw new RemoteError('session/not-found', 'session ' + agent.id + ' was disposed during prompt admission', { sessionId: agent.id })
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
export async function prepareAcpAdmission(
  ctx: Context,
  agent: Agent,
  request: SessionPromptRequest,
  signal: AbortSignal,
  invocation?: RemoteInvocation,
): Promise<PreparedAdmission> {
  // Cancellation keeps its semantics: a cancelled command is never reported as a
  // refused session, even when the session also has an open turn tail.
  signal.throwIfAborted()
  // A session whose previous turn was left open refuses before any durable work:
  // nothing may append onto a turn this process cannot close.
  assertTurnClosed(agent)
  // An ACP turn cannot be interleaved, so a `steer` submission is refused here before
  // any durable work: it would have to interrupt a running prompt. `queue` is accepted
  // only because a busy Session is already refused with `session/agent-busy`, so an
  // accepted queued submit is simply this Session's next turn, run once it is idle.
  if (request.mode === 'steer') {
    // The pinned protocol declares no steer-specific refusal code: `session/steer-unavailable`
    // addresses a queued MessageId this request does not have, so the generic business
    // refusal carries the message instead of inventing a wire code the client cannot read.
    throw badRequest('Antigravity turns cannot be steered while running.')
  }
  assertPromptContent(request.content)
  const requestedZone = request.clientTimeZone
  const clientTimeZone = requestedZone === undefined ? undefined : canonicalClientTimeZone(requestedZone)
  if (requestedZone !== undefined && clientTimeZone === undefined) {
    throw new RemoteError('session/invalid-time-zone', 'clientTimeZone must be UTC or a valid IANA Area/Location name', { value: requestedZone })
  }
  // The caller is recorded only when it is not the owner, so owner prompts keep their exact source.
  const principal = principalOf(invocation)
  const source = {
    kind: 'user',
    rpcId: request.requestId,
    ...(clientTimeZone === undefined ? {} : { clientTimeZone }),
    ...(principal === undefined ? {} : { principal }),
  } satisfies MessageSource
  const fileUploads = optionalService<FileUploadsLike>(ctx, 'fileUploads')
  const { parts, receiptIds } = resolvePromptFileReceipts(
    request.content,
    receiptId => fileUploads?.resolve?.call(fileUploads, agent, receiptId),
  )
  signal.throwIfAborted()
  const attachments = optionalService<AttachmentsLike>(ctx, 'attachments')
  if (typeof attachments?.admitPromptContent !== 'function') {
    throw new RemoteError('gateway/internal', 'attachment admission is unavailable, so an ACP prompt cannot be accepted', {})
  }
  const admitted = await attachments.admitPromptContent.call(attachments, parts)
  signal.throwIfAborted()
  if (admitted.length === 0) throw badRequest('prompt content produced no admitted parts')
  const message = createUserMessage({ content: admitted, source })
  const latestAcpBlocks = await toAcpBlocks(attachments, admitted, signal)
  if (latestAcpBlocks.length === 0) throw badRequest('prompt content carries nothing an ACP agent can read')
  assertLiveAgent(ctx, agent)
  const binding = typeof fileUploads?.bindPrompt === 'function'
    ? fileUploads.bindPrompt.call(fileUploads, agent, receiptIds, request.requestId)
    : undefined
  return createPrepared(message, latestAcpBlocks, binding)
}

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
export async function prepareAcpMessage(
  ctx: Context,
  agent: Agent,
  message: UserMessage,
  signal: AbortSignal,
): Promise<PreparedAdmission> {
  signal.throwIfAborted()
  assertTurnClosed(agent)
  const latestAcpBlocks = await toAcpBlocks(optionalService<AttachmentsLike>(ctx, 'attachments'), message.content, signal)
  if (latestAcpBlocks.length === 0) throw badRequest('this message carries nothing an ACP agent can read')
  return createPrepared(message, latestAcpBlocks, undefined)
}

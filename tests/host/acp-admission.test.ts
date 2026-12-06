/**
 * Defensive seam tests for ACP command admission.
 *
 * These assert the built artifact (`lib/`): admission now asks the recorder's
 * open-turn registry whether a Session may run another turn, and a `src/`
 * import would load a second copy of that registry. The suite builds before running.
 * Every fixture is synthetic; no host, ACP process, profile, or credential is touched,
 * and nothing here reproduces an exploit.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { hasAcceptedRequest } from '../../lib/host/driver/admission-acceptance.js'
import { prepareAcpAdmission, prepareAcpMessage } from '../../lib/host/driver/admission.js'
import { markTurnLeftOpen } from '../../lib/host/driver/driver-native-events.js'

const REQUEST_ID = 'req-1'

/** One user message-shaped event for acceptance recovery fixtures. */
function userEvent(seq, id, source) {
  return { type: 'user/message', seq, data: { id, role: 'user', content: [{ type: 'text', text: 'hi' }], source } }
}

/** A Session double answering the members admission touches. */
function fakeSession(events = [], options = {}) {
  return {
    events,
    seq: options.seq ?? events.length,
    inheritedEventCount: options.inheritedEventCount ?? 0,
    snapshotEvents(fromSeq = 0) {
      return this.events.filter(event => event.seq >= fromSeq)
    },
  }
}

/** An Agent double whose `session` is the given Session. */
function fakeAgent(session) {
  return { id: 'session-1', session }
}

/**
 * Attachment service double: records admitted input and maps receipt-resolved
 * parts to durable-shaped admitted parts, exactly like `admitPromptContent`.
 */
function fakeAttachments(overrides = {}) {
  const admittedInputs = []
  const attachments = {
    admittedInputs,
    async admitPromptContent(content) {
      admittedInputs.push(content)
      return content.map((part) => {
        if (part.type === 'file' || part.type === 'image') return { type: part.type, attachment: part.attachment }
        return part
      })
    },
    ...overrides,
  }
  return attachments
}

/** Upload-service double: resolves receipts and records bindings. */
function fakeFileUploads(staged = {}, overrides = {}) {
  const bound = []
  const fileUploads = {
    bound,
    resolve(agent, receiptId) {
      return staged[receiptId]
    },
    bindPrompt(agent, receiptIds, requestId) {
      const guard = {
        committed: false,
        disposed: false,
        commit() { this.committed = true },
        [Symbol.dispose]() { this.disposed = true },
      }
      bound.push({ agent, receiptIds, requestId, guard })
      return guard
    },
    ...overrides,
  }
  return fileUploads
}

/** A Host-context double exposing services as plain properties. */
function fakeContext(services) {
  return services
}

/** One browser prompt request. */
function promptRequest(content, extra = {}) {
  return { requestId: REQUEST_ID, sessionId: 'session-1', mode: 'queue', content, ...extra }
}

/** Capture the Remote failure code of one rejection. */
async function rejection(promise) {
  try {
    await promise
  } catch (error) {
    return error
  }
  throw new Error('expected the promise to reject')
}

describe('prepareAcpAdmission', () => {
  it('admits one durable user message carrying the real prompt source', async () => {
    const agent = fakeAgent(fakeSession())
    const attachments = fakeAttachments()
    const fileUploads = fakeFileUploads()
    const ctx = fakeContext({ attachments, fileUploads, agents: { get: () => agent } })
    const prepared = await prepareAcpAdmission(
      ctx, agent, promptRequest([{ type: 'text', text: 'hello' }]), new AbortController().signal,
    )
    assert.equal(prepared.message.role, 'user')
    assert.equal(Object.isFrozen(prepared.message), true)
    assert.equal(prepared.message.source.kind, 'user')
    assert.equal(prepared.message.source.rpcId, REQUEST_ID)
    assert.equal('principal' in prepared.message.source, false)
    assert.deepEqual(prepared.message.content, [{ type: 'text', text: 'hello' }])
    assert.deepEqual(prepared.latestAcpBlocks, [{ type: 'text', text: 'hello' }])
    assert.equal(attachments.admittedInputs.length, 1)
  })

  it('reads its services through a Cordis-style context container', async () => {
    const agent = fakeAgent(fakeSession())
    const services = {
      attachments: fakeAttachments(),
      fileUploads: fakeFileUploads(),
      agents: { get: () => agent },
    }
    const prepared = await prepareAcpAdmission(
      { get: name => services[name] }, agent, promptRequest([{ type: 'text', text: 'via get' }]),
      new AbortController().signal,
    )
    assert.deepEqual(prepared.latestAcpBlocks, [{ type: 'text', text: 'via get' }])
  })

  it('keeps a staged upload binding only when the turn commits', async () => {
    const agent = fakeAgent(fakeSession())
    const staged = { 'receipt-1': { type: 'file', attachment: { attachmentId: 'sha256:ff', name: 'a.txt', bytes: 1 } } }
    const fileUploads = fakeFileUploads(staged)
    const ctx = fakeContext({ attachments: fakeAttachments(), fileUploads, agents: { get: () => agent } })
    const signal = new AbortController().signal
    const committed = await prepareAcpAdmission(ctx, agent, promptRequest([{ type: 'file', receiptId: 'receipt-1' }]), signal)
    assert.equal(fileUploads.bound.length, 1)
    assert.deepEqual(fileUploads.bound[0].receiptIds, ['receipt-1'])
    assert.equal(fileUploads.bound[0].requestId, REQUEST_ID)
    committed.commit()
    assert.equal(fileUploads.bound[0].guard.committed, true)
    committed[Symbol.dispose]()
    assert.equal(fileUploads.bound[0].guard.disposed, false)
    const rolledBack = await prepareAcpAdmission(ctx, agent, promptRequest([{ type: 'text', text: 'retry' }]), signal)
    rolledBack[Symbol.dispose]()
    assert.equal(fileUploads.bound[1].guard.disposed, true)
    assert.equal(fileUploads.bound[1].guard.committed, false)
  })

  it('records a caller principal and the canonical client time zone', async () => {
    const agent = fakeAgent(fakeSession())
    const ctx = fakeContext({ attachments: fakeAttachments(), fileUploads: fakeFileUploads(), agents: { get: () => agent } })
    const invocation = { peer: { principal: { kind: 'caller', id: 'peer-7' } } }
    const prepared = await prepareAcpAdmission(
      ctx, agent, promptRequest([{ type: 'text', text: 'hi' }], { clientTimeZone: 'Asia/Shanghai' }),
      new AbortController().signal, invocation,
    )
    assert.equal(prepared.message.source.clientTimeZone, 'Asia/Shanghai')
    assert.deepEqual(prepared.message.source.principal, { kind: 'caller', id: 'peer-7' })
  })

  it('refuses an unusable client time zone instead of storing it', async () => {
    const agent = fakeAgent(fakeSession())
    const ctx = fakeContext({ attachments: fakeAttachments(), fileUploads: fakeFileUploads(), agents: { get: () => agent } })
    for (const zone of [' Asia/Shanghai', 'Mars/Olympus', 'not-a-zone', '']) {
      const error = await rejection(prepareAcpAdmission(
        ctx, agent, promptRequest([{ type: 'text', text: 'hi' }], { clientTimeZone: zone }),
        new AbortController().signal,
      ))
      assert.equal(error.code, 'session/invalid-time-zone', zone)
      assert.equal(error.details.value, zone)
    }
  })

  it('refuses empty and whitespace-only prompts instead of fabricating a continuation', async () => {
    const agent = fakeAgent(fakeSession())
    const attachments = fakeAttachments()
    const fileUploads = fakeFileUploads()
    const ctx = fakeContext({ attachments, fileUploads, agents: { get: () => agent } })
    const signal = new AbortController().signal
    const empty = await rejection(prepareAcpAdmission(ctx, agent, promptRequest([]), signal))
    assert.equal(empty.code, 'gateway/bad-request')
    const blank = await rejection(prepareAcpAdmission(ctx, agent, promptRequest([{ type: 'text', text: '  \n\t ' }]), signal))
    assert.equal(blank.code, 'gateway/bad-request')
    assert.equal(attachments.admittedInputs.length, 0)
    assert.equal(fileUploads.bound.length, 0)
  })

  it('refuses a steer submission before any durable admission work', async () => {
    const agent = fakeAgent(fakeSession())
    const attachments = fakeAttachments()
    const fileUploads = fakeFileUploads()
    const ctx = fakeContext({ attachments, fileUploads, agents: { get: () => agent } })
    // An ACP turn cannot be interleaved, so steering is refused before the receipt
    // resolution, attachment admission, or upload binding that make a turn durable.
    const error = await rejection(prepareAcpAdmission(
      ctx, agent, promptRequest([{ type: 'text', text: 'hi' }], { mode: 'steer' }), new AbortController().signal,
    ))
    assert.equal(error.code, 'gateway/bad-request')
    assert.match(error.message, /cannot be steered while running/)
    assert.equal(attachments.admittedInputs.length, 0)
    assert.equal(fileUploads.bound.length, 0)
  })

  it('refuses a session whose previous turn was left open before any admission work', async () => {
    const session = fakeSession()
    markTurnLeftOpen(session)
    const agent = fakeAgent(session)
    const attachments = fakeAttachments()
    const fileUploads = fakeFileUploads()
    const ctx = fakeContext({ attachments, fileUploads, agents: { get: () => agent } })
    // This process cannot close that open turn, so the refusal comes first: no
    // receipt is resolved, no attachment is admitted, and no upload is bound.
    const error = await rejection(prepareAcpAdmission(
      ctx, agent, promptRequest([{ type: 'text', text: 'hi' }]), new AbortController().signal,
    ))
    assert.equal(error.code, 'gateway/internal')
    assert.equal(
      error.message,
      'The previous Antigravity turn ended without a durable turn/end. This session cannot run more Antigravity turns until it is reloaded.',
    )
    assert.equal(attachments.admittedInputs.length, 0)
    assert.equal(fileUploads.bound.length, 0)
    const message = createUserMessage({ content: [{ type: 'text', text: 'from a command' }], source: { kind: 'user' } })
    const messageError = await rejection(prepareAcpMessage(ctx, agent, message, new AbortController().signal))
    assert.equal(messageError.code, 'gateway/internal')
    assert.equal(attachments.admittedInputs.length, 0)
  })

  it('keeps cancellation semantics ahead of the open-tail refusal', async () => {
    const session = fakeSession()
    markTurnLeftOpen(session)
    const agent = fakeAgent(session)
    const attachments = fakeAttachments()
    const fileUploads = fakeFileUploads()
    const ctx = fakeContext({ attachments, fileUploads, agents: { get: () => agent } })
    const controller = new AbortController()
    controller.abort()
    // A cancelled command is still a cancellation, not a refused session: the abort
    // check runs before the open-tail registry is consulted.
    const promptError = await rejection(prepareAcpAdmission(
      ctx, agent, promptRequest([{ type: 'text', text: 'hi' }]), controller.signal,
    ))
    assert.equal(promptError.name, 'AbortError')
    assert.notEqual(promptError.code, 'gateway/internal')
    const message = createUserMessage({ content: [{ type: 'text', text: 'from a command' }], source: { kind: 'user' } })
    const messageError = await rejection(prepareAcpMessage(ctx, agent, message, controller.signal))
    assert.equal(messageError.name, 'AbortError')
    assert.equal(attachments.admittedInputs.length, 0)
    assert.equal(fileUploads.bound.length, 0)
  })

  it('accepts blank text when an attachment supplies the content', async () => {
    const agent = fakeAgent(fakeSession())
    const fileRef = { attachmentId: 'sha256:0123456789ab', name: 'notes.txt', bytes: 12 }
    const staged = { 'receipt-3': { type: 'file', attachment: fileRef } }
    const ctx = fakeContext({ attachments: fakeAttachments(), fileUploads: fakeFileUploads(staged), agents: { get: () => agent } })
    const prepared = await prepareAcpAdmission(
      ctx, agent, promptRequest([{ type: 'text', text: '   ' }, { type: 'file', receiptId: 'receipt-3' }]),
      new AbortController().signal,
    )
    assert.equal(prepared.latestAcpBlocks.length, 2, 'submitted parts keep their order and text')
    assert.deepEqual(prepared.latestAcpBlocks[0], { type: 'text', text: '   ' })
    assert.equal(prepared.latestAcpBlocks[1].type, 'text')
    assert.ok(prepared.latestAcpBlocks[1].text.includes('notes.txt'))
  })

  it('stops before admitting anything once the caller aborted', async () => {
    const agent = fakeAgent(fakeSession())
    const attachments = fakeAttachments()
    const ctx = fakeContext({ attachments, fileUploads: fakeFileUploads(), agents: { get: () => agent } })
    const controller = new AbortController()
    controller.abort()
    await rejection(prepareAcpAdmission(ctx, agent, promptRequest([{ type: 'text', text: 'hi' }]), controller.signal))
    assert.equal(attachments.admittedInputs.length, 0)
  })

  it('renders an admitted file as bounded handle text with the service-supplied path', async () => {
    const agent = fakeAgent(fakeSession())
    const fileRef = { attachmentId: 'sha256:0123456789ab', name: 'notes.txt', bytes: 12 }
    const staged = { 'receipt-9': { type: 'file', attachment: fileRef } }
    const attachments = fakeAttachments({ fileHostPath: () => '/srv/uploads/notes.txt' })
    const ctx = fakeContext({ attachments, fileUploads: fakeFileUploads(staged), agents: { get: () => agent } })
    const prepared = await prepareAcpAdmission(
      ctx, agent, promptRequest([{ type: 'text', text: 'read this' }, { type: 'file', receiptId: 'receipt-9' }]),
      new AbortController().signal,
    )
    assert.deepEqual(prepared.message.content[1], { type: 'file', attachment: fileRef })
    const block = prepared.latestAcpBlocks[1]
    assert.equal(block.type, 'text')
    assert.ok(block.text.includes('notes.txt'))
    assert.ok(block.text.includes('12 bytes'))
    assert.ok(block.text.includes('sha256:01234567'))
    assert.ok(block.text.includes('/srv/uploads/notes.txt'))
  })

  it('never invents a file path the attachment service did not supply', async () => {
    const agent = fakeAgent(fakeSession())
    const fileRef = { attachmentId: 'sha256:0123456789ab', name: 'notes.txt', bytes: 12 }
    const staged = { 'receipt-9': { type: 'file', attachment: fileRef } }
    const ctx = fakeContext({ attachments: fakeAttachments(), fileUploads: fakeFileUploads(staged), agents: { get: () => agent } })
    const prepared = await prepareAcpAdmission(ctx, agent, promptRequest([{ type: 'file', receiptId: 'receipt-9' }]), new AbortController().signal)
    const block = prepared.latestAcpBlocks[0]
    assert.equal(block.type, 'text')
    assert.ok(block.text.includes('cannot access a readable path'))
    assert.equal(block.text.includes('/'), false)
  })

  it('refuses an upload receipt this session never staged', async () => {
    const agent = fakeAgent(fakeSession())
    const attachments = fakeAttachments()
    const ctx = fakeContext({ attachments, fileUploads: fakeFileUploads(), agents: { get: () => agent } })
    const error = await rejection(prepareAcpAdmission(
      ctx, agent, promptRequest([{ type: 'file', receiptId: 'receipt-missing' }]), new AbortController().signal,
    ))
    assert.equal(error.code, 'session/attachment-invalid')
    assert.equal(error.details.reason, 'FILE_NOT_STAGED')
    assert.equal(attachments.admittedInputs.length, 0)
  })

  it('inlines admitted image bytes with the stored media type', async () => {
    const agent = fakeAgent(fakeSession())
    const imageRef = { attachmentId: 'sha256:0123456789ab', mediaType: 'image/png', bytes: 3, width: 1, height: 1 }
    const attachments = fakeAttachments({
      async admitPromptContent() { return [{ type: 'image', attachment: imageRef }] },
      async readImage() { return { ref: { mediaType: 'image/webp' }, data: new Uint8Array([1, 2, 3]) } },
    })
    const ctx = fakeContext({ attachments, fileUploads: fakeFileUploads(), agents: { get: () => agent } })
    const prepared = await prepareAcpAdmission(
      ctx, agent, promptRequest([{ type: 'image', mediaType: 'image/png', data: 'AQID' }]), new AbortController().signal,
    )
    assert.deepEqual(prepared.latestAcpBlocks, [{ type: 'image', data: 'AQID', mimeType: 'image/webp' }])
    assert.deepEqual(prepared.message.content, [{ type: 'image', attachment: imageRef }])
  })

  it('refuses an image whose bytes cannot be read instead of dropping it', async () => {
    const agent = fakeAgent(fakeSession())
    const imageRef = { attachmentId: 'sha256:0123456789ab', mediaType: 'image/png', bytes: 3, width: 1, height: 1 }
    const admitted = { async admitPromptContent() { return [{ type: 'image', attachment: imageRef }] } }
    const unreadable = fakeAttachments({
      ...admitted,
      async readImage() { throw new Error('store offline') },
    })
    const ctx = fakeContext({ attachments: unreadable, fileUploads: fakeFileUploads(), agents: { get: () => agent } })
    const thrown = await rejection(prepareAcpAdmission(
      ctx, agent, promptRequest([{ type: 'image', mediaType: 'image/png', data: 'AQID' }]), new AbortController().signal,
    ))
    assert.equal(thrown.code, 'session/attachment-invalid')
    assert.equal(thrown.details.reason, 'IMAGE_UNREADABLE')
    const noReader = fakeAttachments(admitted)
    const ctxNoReader = fakeContext({ attachments: noReader, fileUploads: fakeFileUploads(), agents: { get: () => agent } })
    const unavailable = await rejection(prepareAcpAdmission(
      ctxNoReader, agent, promptRequest([{ type: 'image', mediaType: 'image/png', data: 'AQID' }]), new AbortController().signal,
    ))
    assert.equal(unavailable.details.reason, 'IMAGE_TRANSFER_UNAVAILABLE')
  })

  it('keeps the durable offloaded-image placeholder', async () => {
    const agent = fakeAgent(fakeSession())
    const imageRef = { attachmentId: 'sha256:0123456789ab', mediaType: 'image/png', bytes: 3, width: 1, height: 1 }
    const attachments = fakeAttachments({
      async admitPromptContent() { return [{ type: 'image', attachment: imageRef, offloaded: true }] },
    })
    const ctx = fakeContext({ attachments, fileUploads: fakeFileUploads(), agents: { get: () => agent } })
    const prepared = await prepareAcpAdmission(
      ctx, agent, promptRequest([{ type: 'image', mediaType: 'image/png', data: 'AQID' }]), new AbortController().signal,
    )
    assert.equal(prepared.latestAcpBlocks.length, 1)
    assert.equal(prepared.latestAcpBlocks[0].type, 'text')
    assert.ok(prepared.latestAcpBlocks[0].text.includes('image omitted'))
    assert.ok(prepared.latestAcpBlocks[0].text.includes('sha256:01234567'))
  })

  it('refuses admission for an Agent that is no longer live', async () => {
    const agent = fakeAgent(fakeSession())
    const fileUploads = fakeFileUploads()
    const ctx = fakeContext({ attachments: fakeAttachments(), fileUploads, agents: { get: () => ({ id: 'session-1' }) } })
    const error = await rejection(prepareAcpAdmission(ctx, agent, promptRequest([{ type: 'text', text: 'hi' }]), new AbortController().signal))
    assert.equal(error.code, 'session/not-found')
    assert.equal(fileUploads.bound.length, 0)
  })

})

describe('prepareAcpMessage', () => {
  it('projects an already admitted message without staging receipts', async () => {
    const fileUploads = fakeFileUploads()
    const ctx = fakeContext({ attachments: fakeAttachments(), fileUploads })
    const message = createUserMessage({ content: [{ type: 'text', text: 'from a command' }], source: { kind: 'user' } })
    const prepared = await prepareAcpMessage(ctx, fakeAgent(fakeSession()), message, new AbortController().signal)
    assert.equal(prepared.message, message)
    assert.deepEqual(prepared.latestAcpBlocks, [{ type: 'text', text: 'from a command' }])
    prepared.commit()
    prepared[Symbol.dispose]()
    assert.equal(fileUploads.bound.length, 0)
  })

  it('refuses a message that carries nothing an ACP agent can read', async () => {
    const ctx = fakeContext({ attachments: fakeAttachments(), fileUploads: fakeFileUploads() })
    const message = createUserMessage({ content: [], source: { kind: 'user' } })
    const error = await rejection(prepareAcpMessage(ctx, fakeAgent(fakeSession()), message, new AbortController().signal))
    assert.equal(error.code, 'gateway/bad-request')
  })
})

describe('hasAcceptedRequest', () => {
  it('recognizes an accepted prompt id in the durable log', () => {
    const session = fakeSession([userEvent(0, 'm1', { kind: 'user', rpcId: 'req-1' })])
    assert.equal(hasAcceptedRequest(session, 'req-1'), true)
    assert.equal(hasAcceptedRequest(session, 'req-2'), false)
  })

  it('counts an inbox splice as acceptance', () => {
    const session = fakeSession([{
      type: 'agent/inbox/spliced',
      seq: 0,
      data: { inserted: [{ id: 'm2', source: { kind: 'retry', rpcId: 'req-9' } }] },
    }])
    assert.equal(hasAcceptedRequest(session, 'req-9'), true)
  })

  it('does not treat a fork-inherited message as a new request in the child', () => {
    const session = fakeSession([userEvent(0, 'm3', { kind: 'user', rpcId: 'req-parent' })], { inheritedEventCount: 1 })
    assert.equal(hasAcceptedRequest(session, 'req-parent'), false)
  })

  it('ignores user messages without a prompt identity', () => {
    const session = fakeSession([userEvent(0, 'm4', { kind: 'user' })])
    assert.equal(hasAcceptedRequest(session, 'req-1'), false)
  })

  it('observes an acceptance appended after the first look', () => {
    const session = fakeSession([])
    assert.equal(hasAcceptedRequest(session, 'req-late'), false)
    session.events.push(userEvent(0, 'm5', { kind: 'user', rpcId: 'req-late' }))
    session.seq = 1
    assert.equal(hasAcceptedRequest(session, 'req-late'), true)
    assert.equal(hasAcceptedRequest(session, 'req-other'), false)
  })

  it('ignores unrelated events', () => {
    const session = fakeSession([{ type: 'turn/start', seq: 0, data: {} }])
    assert.equal(hasAcceptedRequest(session, 'req-1'), false)
  })
})

/**
 * Non-interrupting prompt queue and native steering probe for AGY ACP sessions.
 *
 * Aligns with DSH's native `agent.inbox` (`nextTurn` -> `placement: 'queued'` in
 * `QueueDock`; `nextStep` user messages -> `placement: 'steering'`, held outside
 * `QueueDock` with no row-level dock visibility) so `SessionState.queue`,
 * `observeState`, `updateQueue` (`edit` / `remove` / `steer`), and `requestId`
 * idempotency all work without ever interrupting a running or parked ACP prompt.
 *
 * @module host/driver/prompt-queue
 */
import { freezeMessage } from '@deepseek-ai/dsh-llm';
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol';
export const defaultAcpSteeringProbe = {
    canSteer: () => 'promptRequired',
};
function optionalFileUploads(ctx) {
    const withGet = ctx;
    if (typeof withGet.get === 'function') {
        try {
            return withGet.get('fileUploads');
        }
        catch {
            return undefined;
        }
    }
    return ctx.fileUploads;
}
function hasTextContent(content) {
    return content.some(block => block.type === 'text' && typeof block.text === 'string' && block.text.trim().length > 0);
}
function createMemoryInbox() {
    const nextTurn = [];
    const nextStep = [];
    return {
        get nextTurn() { return nextTurn; },
        get nextStep() { return nextStep; },
        append(target, message) {
            if (target === 'next-step')
                nextStep.push(message);
            else
                nextTurn.push(message);
        },
        replace(id, message) {
            const turnIdx = nextTurn.findIndex(m => m.id === id);
            if (turnIdx >= 0) {
                nextTurn[turnIdx] = message;
                return true;
            }
            const stepIdx = nextStep.findIndex(m => m.id === id);
            if (stepIdx >= 0) {
                nextStep[stepIdx] = message;
                return true;
            }
            return false;
        },
        remove(id) {
            const turnIdx = nextTurn.findIndex(m => m.id === id);
            if (turnIdx >= 0) {
                nextTurn.splice(turnIdx, 1);
                return true;
            }
            const stepIdx = nextStep.findIndex(m => m.id === id);
            if (stepIdx >= 0) {
                nextStep.splice(stepIdx, 1);
                return true;
            }
            return false;
        },
    };
}
export class AcpPromptQueue {
    ctx;
    fallbackInboxes = new WeakMap();
    suppressedDrain = new Set();
    inFlightRequestIds = new Map();
    claimingIds = new Map();
    probe;
    constructor(ctx, probe = defaultAcpSteeringProbe) {
        this.ctx = ctx;
        this.probe = probe;
    }
    canSteer(agent) {
        return this.probe.canSteer(agent);
    }
    inboxOf(agent) {
        // Use DSH's strongly-typed `agent.inbox` directly without casting; only fall back for minimal unit-test stubs.
        if (agent.inbox !== undefined)
            return agent.inbox;
        let fallback = this.fallbackInboxes.get(agent);
        if (fallback === undefined) {
            fallback = createMemoryInbox();
            this.fallbackInboxes.set(agent, fallback);
        }
        return fallback;
    }
    trackInFlightRequest(sessionId, requestId) {
        if (!requestId)
            return () => { };
        let set = this.inFlightRequestIds.get(sessionId);
        if (set === undefined) {
            set = new Set();
            this.inFlightRequestIds.set(sessionId, set);
        }
        set.add(requestId);
        return () => {
            const current = this.inFlightRequestIds.get(sessionId);
            if (!current)
                return;
            current.delete(requestId);
            if (current.size === 0)
                this.inFlightRequestIds.delete(sessionId);
        };
    }
    hasRequestId(agent, requestId) {
        if (this.inFlightRequestIds.get(agent.id)?.has(requestId))
            return true;
        const inbox = this.inboxOf(agent);
        const matches = (message) => message.source.kind === 'user' && 'rpcId' in message.source && message.source.rpcId === requestId;
        return inbox.nextStep.some(matches) || inbox.nextTurn.some(matches);
    }
    hasPending(agent) {
        const inbox = this.inboxOf(agent);
        return inbox.nextStep.some(m => m.source.kind === 'user') || inbox.nextTurn.length > 0;
    }
    /** Record a validated prompt in `agent.inbox` without interrupting active/parked work. */
    enqueue(agent, message, mode) {
        const target = mode === 'steer' ? 'next-step' : 'next-turn';
        this.inboxOf(agent).append(target, message);
        this.suppressedDrain.delete(agent.id);
    }
    /**
     * Dequeue the next prompt to run once the session settles naturally:
     * user `'steering'` entries (`nextStep`, FIFO) take precedence over `'queued'` (`nextTurn`, FIFO).
     */
    peekNext(agent) {
        const inbox = this.inboxOf(agent);
        return inbox.nextStep.find(m => m.source.kind === 'user') ?? inbox.nextTurn[0];
    }
    markClaiming(sessionId, id) { this.claimingIds.set(sessionId, id); }
    clearClaiming(sessionId, id) { if (this.claimingIds.get(sessionId) === id)
        this.claimingIds.delete(sessionId); }
    removeById(agent, id) { this.inboxOf(agent).remove(id); }
    retireMessage(agent, message) {
        const source = message.source;
        if (source.kind === 'user' && 'rpcId' in source && typeof source.rpcId === 'string') {
            optionalFileUploads(this.ctx)?.retirePrompt?.(agent, source.rpcId);
        }
    }
    dequeueNext(agent) {
        const chosen = this.peekNext(agent);
        if (chosen === undefined)
            return undefined;
        this.inboxOf(agent).remove(chosen.id);
        return chosen;
    }
    /** Suppress automatic drain after an explicit Stop (`cancelSession` / `agy-wait` stop). */
    suppressDrain(sessionId) {
        this.suppressedDrain.add(sessionId);
    }
    allowDrain(sessionId) {
        this.suppressedDrain.delete(sessionId);
    }
    shouldDrain(agent) {
        return !this.suppressedDrain.has(agent.id) && this.hasPending(agent);
    }
    /** Apply native DSH `updateQueue` (`edit` / `remove` / `steer`) without calling `agent.steer()`. */
    updateQueue(agent, request, acceptingSteer) {
        if (request.action.kind === 'edit') {
            if (request.action.content.some(block => block.type !== 'text')) {
                throw new RemoteError('session/attachment-invalid', 'queue edits accept text content only', { reason: 'QUEUE_EDIT_NON_TEXT' });
            }
            if (!hasTextContent(request.action.content)) {
                throw new RemoteError('gateway/bad-request', 'queue edit content must include non-whitespace text', {});
            }
        }
        const inbox = this.inboxOf(agent);
        const nextTurn = inbox.nextTurn.find(m => m.id === request.itemId);
        const nextStep = inbox.nextStep.find(m => m.id === request.itemId);
        const located = nextTurn === undefined
            ? nextStep === undefined ? undefined : { target: 'next-step', message: nextStep }
            : { target: 'next-turn', message: nextTurn };
        if (located === undefined || this.claimingIds.get(agent.id) === request.itemId) {
            throw new RemoteError('session/queue-item-not-found', 'queued item is no longer pending', { itemId: request.itemId });
        }
        const { target, message } = located;
        if (request.action.kind === 'steer' && (target !== 'next-turn' || !acceptingSteer)) {
            throw new RemoteError('session/steer-unavailable', 'current turn no longer accepts steering', { itemId: request.itemId });
        }
        switch (request.action.kind) {
            case 'edit':
                inbox.replace(request.itemId, freezeMessage({
                    ...message,
                    content: [...request.action.content],
                }));
                break;
            case 'remove': {
                inbox.remove(request.itemId);
                const source = message.source;
                if (source.kind === 'user' && 'rpcId' in source && typeof source.rpcId === 'string') {
                    optionalFileUploads(this.ctx)?.retirePrompt?.(agent, source.rpcId);
                }
                break;
            }
            case 'steer':
                // Promote within inbox without invoking `agent.steer()`, which would wake the native DSH loop.
                inbox.remove(request.itemId);
                inbox.append('next-step', message);
                break;
        }
        return { accepted: true };
    }
    releaseSession(sessionId) {
        this.suppressedDrain.add(sessionId);
        this.inFlightRequestIds.delete(sessionId);
        this.claimingIds.delete(sessionId);
    }
    dispose() {
        this.suppressedDrain.clear();
        this.inFlightRequestIds.clear();
        this.claimingIds.clear();
    }
}
//# sourceMappingURL=prompt-queue.js.map
/** One ACP assistant message: exact durable stream plus dense live frames. */
import { brandString } from '@deepseek-ai/dsh-brand';
import { AssistantStreamAccumulator, BlockAssembler, } from '@deepseek-ai/dsh-llm';
/**
 * Mirrors the canonical agent-loop `AssistantStreamAttempt`: one attempt folds the
 * chunks of one assistant message into the durable compact stream while publishing
 * dense process-local frames, and settles only after the matching Session append
 * committed. ACP rounds arrive as text/thought chunks plus whole tool calls, so an
 * attempt accumulates those into the same chunk protocol the loop consumes.
 */
export class AcpStreamAttempt {
    nextRevision;
    turn;
    step;
    emit;
    accumulator = new AssistantStreamAccumulator();
    assembler = new BlockAssembler();
    blockIndexes = new Map();
    nextIndex = 0;
    chunkIndex = 0;
    opened = false;
    terminal = false;
    /** Attempt identity unique within this Agent lifecycle. */
    attemptId;
    constructor(sessionId, attempt, nextRevision, turn, step, emit) {
        this.nextRevision = nextRevision;
        this.turn = turn;
        this.step = step;
        this.emit = emit;
        this.attemptId = brandString(`${sessionId}:${attempt}`);
    }
    /** Whether this attempt already published its terminal frame. */
    get ended() { return this.terminal; }
    /** Number of chunk frames published so far (also the dense next chunk index). */
    get chunkCount() { return this.chunkIndex; }
    /** Publish the opening marker before the first delivered chunk. */
    start() {
        if (this.opened || this.terminal)
            return;
        this.opened = true;
        this.emit({ type: 'start', attemptId: this.attemptId, revision: this.nextRevision(), turn: this.turn, step: this.step });
    }
    /** Store one chunk once, then feed durable compaction, assembly, and live publication. */
    push(chunk) {
        if (this.terminal)
            return;
        const timed = this.accumulator.push({ time: Date.now(), chunk });
        this.assembler.push(timed.chunk);
        this.emit({ type: 'chunk', attemptId: this.attemptId, revision: this.nextRevision(), index: this.chunkIndex, time: timed.time, chunk: timed.chunk });
        this.chunkIndex += 1;
    }
    /** Append one reasoning delta to this attempt's reasoning block. */
    pushThought(text) { this.pushDelta('reasoning', text); }
    /** Append one visible text delta to this attempt's text block. */
    pushText(text) { this.pushDelta('text', text); }
    /** Advertise one whole ACP tool call as a tool-call block and return its exact identity. */
    pushToolCall(input) {
        const index = this.allocate();
        const block = { type: 'tool-call', id: input.callId, name: input.name, arguments: input.arguments };
        this.push({ type: 'block-start', index, blockType: 'tool-call' });
        this.push({ type: 'tool-call-delta', index, id: input.callId, name: input.name, argumentsDelta: input.arguments });
        this.push({ type: 'block-end', index, block });
        return input;
    }
    /** Canonical completed-message blocks from the same chunks. */
    blocks() { return this.assembler.blocks(); }
    /** Safe visible prefix when cancellation interrupts the attempt (tool calls omitted). */
    interruptedBlocks() { return this.assembler.interruptedBlocks(); }
    /** Exact compact stream for the durable settlement. */
    stream() { return [...this.accumulator.snapshot()]; }
    /**
     * Publish settlement after the matching durable event commits.
     * @param eventType - durable settlement type.
     * @param append - synchronous Session append returning its committed seq.
     */
    settle(eventType, append) {
        this.start();
        let seq;
        try {
            seq = append();
        }
        catch (error) {
            this.abandon();
            throw error;
        }
        this.finish({ kind: 'committed', eventType, seq });
    }
    /** Publish abandonment when no durable attempt event can be committed. */
    abandon() { this.finish({ kind: 'abandoned' }); }
    pushDelta(kind, text) {
        if (!text || this.terminal)
            return;
        let index = this.blockIndexes.get(kind);
        if (index === undefined) {
            index = this.allocate();
            this.blockIndexes.set(kind, index);
        }
        this.push(kind === 'reasoning'
            ? { type: 'reasoning-delta', index, text }
            : { type: 'text-delta', index, text });
    }
    allocate() {
        const index = this.nextIndex;
        this.nextIndex += 1;
        return index;
    }
    finish(outcome) {
        if (this.terminal)
            return;
        this.terminal = true;
        this.emit({ type: 'end', attemptId: this.attemptId, revision: this.nextRevision(), index: this.chunkIndex, outcome });
    }
}
//# sourceMappingURL=stream-attempt.js.map
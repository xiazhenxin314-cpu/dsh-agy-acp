/** One ACP assistant message: exact durable stream plus dense live frames. */
import type { AssistantStreamFrame } from '@deepseek-ai/dsh-agent';
import { type AssistantStreamRecord, type ContentBlock, type LlmAttemptId, type StreamChunk, type ToolCallId } from '@deepseek-ai/dsh-llm';
import type { SessionSeq } from '@deepseek-ai/dsh-session';
/** Advertised tool call identity shared verbatim by its assistant block and its `tool/call` event. */
export interface AdvertisedToolCall {
    readonly callId: ToolCallId;
    readonly name: string;
    /** Raw arguments JSON exactly as advertised in the assistant `tool-call` block. */
    readonly arguments: string;
}
/**
 * Mirrors the canonical agent-loop `AssistantStreamAttempt`: one attempt folds the
 * chunks of one assistant message into the durable compact stream while publishing
 * dense process-local frames, and settles only after the matching Session append
 * committed. ACP rounds arrive as text/thought chunks plus whole tool calls, so an
 * attempt accumulates those into the same chunk protocol the loop consumes.
 */
export declare class AcpStreamAttempt {
    private readonly nextRevision;
    readonly turn: number;
    readonly step: number;
    private readonly emit;
    private readonly accumulator;
    private readonly assembler;
    private readonly blockIndexes;
    private nextIndex;
    private chunkIndex;
    private opened;
    private terminal;
    /** Attempt identity unique within this Agent lifecycle. */
    readonly attemptId: LlmAttemptId;
    constructor(sessionId: string, attempt: number, nextRevision: () => number, turn: number, step: number, emit: (frame: AssistantStreamFrame) => void);
    /** Whether this attempt already published its terminal frame. */
    get ended(): boolean;
    /** Number of chunk frames published so far (also the dense next chunk index). */
    get chunkCount(): number;
    /** Publish the opening marker before the first delivered chunk. */
    start(): void;
    /** Store one chunk once, then feed durable compaction, assembly, and live publication. */
    push(chunk: StreamChunk): void;
    /** Append one reasoning delta to this attempt's reasoning block. */
    pushThought(text: string): void;
    /** Append one visible text delta to this attempt's text block. */
    pushText(text: string): void;
    /** Advertise one whole ACP tool call as a tool-call block and return its exact identity. */
    pushToolCall(input: AdvertisedToolCall): AdvertisedToolCall;
    /** Canonical completed-message blocks from the same chunks. */
    blocks(): ContentBlock[];
    /** Safe visible prefix when cancellation interrupts the attempt (tool calls omitted). */
    interruptedBlocks(): ContentBlock[];
    /** Exact compact stream for the durable settlement. */
    stream(): AssistantStreamRecord[];
    /**
     * Publish settlement after the matching durable event commits.
     * @param eventType - durable settlement type.
     * @param append - synchronous Session append returning its committed seq.
     */
    settle(eventType: 'assistant/message' | 'assistant/attempt', append: () => SessionSeq): void;
    /** Publish abandonment when no durable attempt event can be committed. */
    abandon(): void;
    private pushDelta;
    private allocate;
    private finish;
}

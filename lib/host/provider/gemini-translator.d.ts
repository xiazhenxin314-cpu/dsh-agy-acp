import type { ImageAttachmentRef } from '@deepseek-ai/dsh-attachment';
import type { ContentBlock, GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm';
/** Standard base64 of `"skip_thought_signature_validator"` required by `agy`'s Go protobuf client. */
export declare const PLACEHOLDER_THOUGHT_SIGNATURE: string;
export interface GeminiPart {
    readonly text?: string;
    readonly thought?: boolean;
    readonly thoughtSignature?: string;
    readonly inlineData?: {
        readonly mimeType?: string;
        readonly data?: string;
    };
    readonly fileData?: {
        readonly mimeType?: string;
        readonly fileUri?: string;
    };
    readonly functionCall?: {
        readonly id?: string;
        readonly name: string;
        readonly args?: Record<string, unknown>;
    };
    readonly functionResponse?: {
        readonly id?: string;
        readonly name: string;
        readonly response?: unknown;
        readonly parts?: readonly GeminiPart[];
    };
}
export interface GeminiContent {
    readonly role?: string;
    readonly parts?: readonly GeminiPart[];
}
export interface GeminiThinkingConfig {
    readonly includeThoughts?: boolean;
    readonly thinkingLevel?: string;
    readonly thinkingBudget?: number;
}
export interface GeminiGenerateRequest {
    readonly contents?: readonly GeminiContent[];
    readonly systemInstruction?: {
        readonly parts?: readonly GeminiPart[];
    };
    readonly system_instruction?: {
        readonly parts?: readonly GeminiPart[];
    };
    readonly tools?: readonly {
        readonly functionDeclarations?: readonly {
            readonly name: string;
            readonly description?: string;
            readonly parameters?: Record<string, unknown>;
            readonly parametersJsonSchema?: Record<string, unknown>;
        }[];
    }[];
    readonly generationConfig?: {
        readonly maxOutputTokens?: number;
        readonly temperature?: number;
        readonly thinkingConfig?: GeminiThinkingConfig;
    };
}
export interface TranslationTarget {
    readonly provider: string;
    readonly model: string;
    readonly supportsImages: boolean;
    readonly supportedEfforts?: readonly string[];
    readonly defaultEffort?: string;
    readonly explicitEffort?: string;
}
export interface CachedAssistantReplay {
    readonly reasoningBlocks: readonly ContentBlock[];
    readonly replayState?: unknown;
}
export type InlineImageResolver = (bytes: Uint8Array, mimeType: string) => Promise<ImageAttachmentRef | null>;
export type AssistantReplayLookup = (toolCallId: string) => CachedAssistantReplay | undefined;
export declare function deriveDeterministicToolCallId(turnIdx: number, partIdx: number, name: string, args: unknown): string;
export declare function normalizeGeminiToolSchema(node: unknown): Record<string, unknown>;
export declare function mapThinkingConfigToEffort(thinking: GeminiThinkingConfig | undefined, target: Pick<TranslationTarget, 'supportedEfforts' | 'defaultEffort' | 'explicitEffort'>): string | undefined;
export declare function isBackgroundTitleRequest(url: string, body: GeminiGenerateRequest): boolean;
export declare function estimateCountTokens(body: GeminiGenerateRequest): number;
export declare function toGeminiErrorEnvelope(status: number, message: string): {
    readonly error: {
        readonly code: number;
        readonly message: string;
        readonly status: string;
    };
};
export declare function geminiRequestToDshOptions(body: GeminiGenerateRequest, target: TranslationTarget, resolveImage?: InlineImageResolver, lookupReplay?: AssistantReplayLookup): Promise<GenerateOptions>;
export interface GeminiStreamState {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    cachedReadTokens: number;
    reasoningTokens: number;
}
export declare function createGeminiStreamState(): GeminiStreamState;
/** Translate one DSH `StreamChunk` into zero or more Gemini SSE JSON payloads. */
export declare function dshChunkToGeminiPayloads(chunk: StreamChunk, state: GeminiStreamState): readonly Record<string, unknown>[];

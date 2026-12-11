import type { Session } from '@deepseek-ai/dsh-session';
import type { AgySubagentItem, AgyTranscriptEntry } from '../../shared/workbench-contracts.js';
export declare const AGY_MIRROR_PREFIX = "agym-";
export declare const MAX_ENTRY_CHARS = 8192;
export interface MirrorEventLike {
    readonly type?: string;
    readonly data?: Record<string, unknown>;
}
export interface ReconstructedMirrorState {
    readonly turnOpen: boolean;
    readonly step: number;
    readonly promptWritten: boolean;
    readonly mirroredEntries: number;
    readonly settled: boolean;
    readonly hasDescriptor: boolean;
}
export declare function appendCustomEvent(session: Session, type: string, data: unknown): void;
export declare function readSessionEvents(session: Session): Promise<readonly MirrorEventLike[]>;
export declare function truncateText(text: string, max?: number): string;
export declare function sanitizeLabel(item: AgySubagentItem): string;
export declare function deriveMirrorChildId(parentSessionId: string, stableKey: string): string;
export declare function isAgyMirrorChildId(sessionId: string): boolean;
export declare function formatTranscriptEntry(entry: AgyTranscriptEntry): {
    readonly role: 'user' | 'assistant';
    readonly text: string;
} | null;
export declare function reconstructMirrorState(events: readonly MirrorEventLike[]): ReconstructedMirrorState;

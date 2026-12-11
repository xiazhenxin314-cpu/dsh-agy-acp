import type { AgyArtifactRef, AgySwarmPlanSnapshot } from '../../shared/workbench-contracts.js';
import { type BrainConversationContext } from './brain-path.js';
export declare const MAX_JSON_FILE_BYTES: number;
export declare const MAX_BOARD_FILE_BYTES: number;
export declare const MAX_BOARD_MESSAGES = 250;
export declare const MAX_TRANSCRIPT_TAIL_BYTES: number;
export declare const MAX_TRANSCRIPT_ENTRIES = 200;
export declare const MAX_ARTIFACT_BYTES: number;
/** Most servable artifacts one conversation scan may report. */
export declare const MAX_CONV_ARTIFACTS = 32;
/** Most roster members one workbench snapshot may describe. */
export declare const MAX_SNAPSHOT_MEMBERS = 64;
/** Most live subagent conversations one workbench snapshot may inspect on disk. */
export declare const MAX_LIVE_SUBAGENT_SCANS = 16;
/** Most directory entries one artifact scan may stat, across every level it walks. */
export declare const MAX_SCAN_ENTRIES = 512;
/** Bytes one snapshot always keeps for member transcripts and live-subagent scans. */
export declare const MEMBER_TRANSCRIPT_BUDGET: number;
/** Bytes the plan and the board may read; they never draw on the member allowance. */
export declare const BOARD_READ_BUDGET: number;
/**
 * Two byte pools, one scan count, and one wall clock. Member transcripts and
 * live-subagent scans draw on `remainingBytes`; the plan and the board draw on
 * `remainingBoardBytes`, each still bounded by its own file limit, so a board at
 * its cap can never starve the MEMBER_TRANSCRIPT_BUDGET kept for the members.
 * The clock is armed when the snapshot opens and re-armed when the member pass
 * begins, so a slow plan/board read never spends the members' window.
 */
export interface TranscriptReadBudget {
    /** Bytes left for member transcripts and live-subagent scans. */
    remainingBytes: number;
    /** Bytes left for the plan and the board, which are each capped by their own file limit. */
    remainingBoardBytes: number;
    /** Live-subagent artifact scans this snapshot may still run. */
    remainingScans: number;
    /** Wall-clock instant (ms) after which the current pass stops reading. */
    deadline: number;
}
/** One snapshot's allowance: two byte pools, a bounded scan count, and a bounded wall clock. */
export declare function createSnapshotReadBudget(): TranscriptReadBudget;
/** Re-arm the wall clock as the member pass begins: plan/board read time is not charged to it. */
export declare function startMemberClock(budget: TranscriptReadBudget): void;
export declare function transcriptBudgetExhausted(budget: TranscriptReadBudget): boolean;
/** Take one live-subagent scan: it costs a scan slot and the member clock, never transcript bytes. */
export declare function chargeSnapshotScan(budget: TranscriptReadBudget): boolean;
export declare const MIME_BY_EXT: Record<string, string>;
/** SVG is deliberately absent: active markup is never served inline as a brain artifact. */
export declare const IMAGE_EXTENSIONS: Set<string>;
export declare const REJECTED_ARTIFACT_EXTENSIONS: Set<string>;
export declare function isValidConvId(convId: string): boolean;
export declare function defaultBrainRoots(): string[];
export declare function parseJsonLines(text: string): Record<string, unknown>[];
export declare function oneLine(text: string, maxLen?: number): string;
export declare function extractMentions(text: string): string[];
export declare function toArtifactUrl(convId: string, relPath: string): string;
export declare function extractConvIdFromTextOrRecord(val: unknown): string | null;
/** Read JSON through a checked conversation context, never an independently derived path. */
export declare function readConversationJson(ctx: BrainConversationContext | null, relPath: string, maxBytes?: number): Promise<unknown | null>;
/** Read a bounded tail through a checked conversation context. */
export declare function readConversationTail(ctx: BrainConversationContext | null, relPath: string, maxBytes: number): Promise<{
    text: string;
    truncated: boolean;
    mtimeMs: number;
} | null>;
/**
 * Summarize a member/worker transcript through a checked conversation context.
 * Returns null when the context is absent or the caller's snapshot budget is
 * spent, so a large roster degrades instead of reading every transcript.
 */
export declare function summarizeConversationTranscript(ctx: BrainConversationContext | null, budget?: TranscriptReadBudget): Promise<{
    steps: number;
    lastActivity: string | null;
    error: string | null;
    idle: boolean | null;
    mtimeMs: number;
} | null>;
export declare function parsePlanJson(raw: unknown, mtimeMs?: number): AgySwarmPlanSnapshot | null;
/**
 * Pure read-only parsers for Antigravity brain files: JSON/JSONL normalization,
 * bounded transcript tails and summaries, plan normalization, and a bounded
 * artifact scan of one checked conversation directory. No reader instance,
 * live state, HTTP surface, or path derivation beyond a checked context lives here.
 */
/**
 * Scan one checked conversation for servable raster images; links are never followed.
 * The newest artifacts win: a directory's entries are ranked by mtime before the cap
 * applies, so a busy conversation never hides the file that was just produced.
 */
export declare function scanConvDirArtifacts(ctx: BrainConversationContext | null): Promise<AgyArtifactRef[]>;

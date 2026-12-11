/**
 * Pure helpers for the Antigravity auth surface: sanitized child env,
 * `agy usage --json` parsing, OAuth login-output classification (official
 * origin allowlist, redirect_uri-derived callback port), loopback callback
 * validation, and diagnostic redaction.
 *
 * Nothing here spawns a process or performs I/O, so every helper is safe to
 * call from a test with synthetic strings. Process lifetime and kill
 * escalation live in `login-attempt.ts`.
 *
 * @module host/acp/auth-parsers
 */
import type { AgyAuthQuotaGroup } from '../../shared/contracts.js';
export declare const DEFAULT_USAGE_CACHE_TTL_MS = 15000;
export declare const USAGE_TIMEOUT_MS = 12000;
export declare const MAX_USAGE_BYTES: number;
export declare const DEFAULT_LOGIN_URL_TIMEOUT_MS = 15000;
export declare const LOGIN_PROCESS_MAX_LIFETIME_MS: number;
/** How long a line-less login-output burst may stay quiet before it is parsed. */
export declare const LOGIN_URL_PARSE_DELAY_MS = 120;
/** Per-field cap for retained login output (never echoed to the Client). */
export declare const MAX_LOGIN_OUTPUT_CHARS: number;
/** SIGTERM -> SIGKILL window used by `ChildShutdown`. */
export declare const DEFAULT_KILL_GRACE_MS = 1500;
/** An OAuth loopback listener is only trusted at an unprivileged port. */
export declare const MIN_LOOPBACK_PORT = 1024;
export declare const MAX_LOOPBACK_PORT = 65535;
/**
 * The only origins an `agy acp --login` sign-in URL may use. A URL outside
 * this list is reported as unrecognized instead of being shown to the user:
 * the CLI prints attacker-controlled text only if its own output was tampered
 * with, and a pasted token must never leave the Host.
 */
export declare const LOGIN_URL_ORIGINS: readonly string[];
export declare class AuthCallbackValidationError extends Error {
    constructor(message: string);
}
export declare function buildSanitizedAgyEnv(baseEnv?: NodeJS.ProcessEnv): NodeJS.ProcessEnv;
export declare function parseAgyUsageJson(stdout: string): {
    readonly signedIn: boolean;
    readonly quotaGroups: AgyAuthQuotaGroup[];
};
export declare function parseLoggedInEmail(output: string): string | null;
export declare function validateOAuthCodeInput(rawInput: string): string;
/** A sign-in URL taken from the CLI output, plus its loopback callback port. */
export interface ParsedLoginUrl {
    readonly authUrl: string;
    readonly expectedPort: number | null;
}
/**
 * Classification of one `agy acp --login` output burst. `unrecognized` is a
 * distinct state, not a timeout: the CLI printed an https URL that is not an
 * official sign-in endpoint, so the Host keeps waiting but reports the
 * difference instead of silently treating it as "no output yet".
 */
export type LoginOutputClassification = ({
    readonly kind: 'url';
} & ParsedLoginUrl) | {
    readonly kind: 'unrecognized';
} | {
    readonly kind: 'none';
};
export declare function isAllowedLoginUrl(rawUrl: string): boolean;
export declare function classifyLoginOutput(output: string): LoginOutputClassification;
/** Backwards-compatible view: only an allowlisted sign-in URL is returned. */
export declare function parseOAuthLoginOutput(output: string): ParsedLoginUrl | null;
export declare function validateLocalCallbackUrl(rawUrl: string, expectedPort: number | null): URL;
/** Cap for a retained (never published) diagnostic string. */
export declare const MAX_DIAGNOSTIC_CHARS = 2000;
/**
 * Strip anything shaped like a callback URL or an OAuth code from text that
 * the Host may retain for local diagnostics. Child stdout/stderr is never sent
 * to the Client; this is the second line of defence for logs and snapshots.
 */
export declare function redactSensitiveDiagnostic(text: string): string;

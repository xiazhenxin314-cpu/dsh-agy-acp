/**
 * Minimal dependency-free loopback HTTP+SSE MCP server for exposing DSH tools
 * to `agy acp` sessions over `/mcp/:tenantKey` with timing-safe bearer auth.
 *
 * Lifecycle guarantees owned here:
 * - `releaseTenant` is idempotent. Each tenant owns an AbortController fused
 *   into every `tools/call` signal, so revocation aborts in-flight DSH tool
 *   executions immediately, answers their pending SSE responses with a
 *   JSON-RPC error, and drops the tenant (later requests get 401).
 * - `close()` is awaited: it releases tenants, ends their SSE responses, and
 *   drops the tracked keep-alive sockets so `server.close()` resolves.
 * - `start()`/`close()` are race-safe through a generation counter. A close
 *   during start waits for that start and then closes its listener; a start
 *   after close opens a fresh generation.
 * - The listener installs `error`/`clientError` handlers and bounded
 *   header/request/keep-alive timeouts; bearer tokens are never logged.
 *
 * `tools/list` is answered from an immutable snapshot taken at
 * `registerTenant`, and `capabilities.tools.listChanged` is false. The driver
 * registers one tenant per turn, so a tool-set change arrives as a new tenant
 * (new URL) instead of a `notifications/tools/list_changed` push.
 *
 * @module host/mcp/mcp-bridge
 */
export interface McpBridgeToolDescriptor {
    readonly name: string;
    readonly description: string;
    readonly inputSchema: Record<string, unknown>;
}
export type McpBridgeContent = {
    readonly type: 'text';
    readonly text: string;
} | {
    readonly type: 'image';
    readonly data: string;
    readonly mimeType: string;
};
export interface McpBridgeCallResult {
    readonly content: McpBridgeContent[];
    readonly isError?: boolean;
}
export interface McpTenantHandler {
    listTools(): McpBridgeToolDescriptor[];
    callTool(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<McpBridgeCallResult>;
}
export interface McpTenantRegistration {
    readonly tenantKey: string;
    readonly secret: string;
    readonly url: string;
    readonly headers: ReadonlyArray<{
        readonly name: string;
        readonly value: string;
    }>;
}
export interface McpBridgeOptions {
    /** SSE comment interval for long `tools/call` responses. */
    readonly keepAliveMs?: number;
    /** Bounded ceiling for receiving request headers; never disabled. */
    readonly headersTimeoutMs?: number;
    /** Bounded ceiling for receiving a whole request; never disabled. */
    readonly requestTimeoutMs?: number;
    /** Idle keep-alive budget between requests; never disabled. */
    readonly keepAliveTimeoutMs?: number;
    readonly log?: (message: string) => void;
}
export declare class McpBridge {
    private live;
    private startPromise;
    /** Bumped by close(); an open that began under an older value self-closes. */
    private generation;
    private readonly keepAliveMs;
    private readonly headersTimeoutMs;
    private readonly requestTimeoutMs;
    private readonly keepAliveTimeoutMs;
    private readonly tenants;
    /** Split field/assignment (not a parameter property) so strip-types can load this module. */
    private readonly options;
    constructor(options?: McpBridgeOptions);
    get listening(): boolean;
    get url(): string;
    start(): Promise<void>;
    /** Awaited shutdown; a start in flight is waited for, then invalidated. */
    close(): Promise<void>;
    registerTenant(handler: McpTenantHandler): McpTenantRegistration;
    /**
     * Idempotent revocation: the tenant's fused signal aborts in-flight calls
     * (the DSH tool execution sees it), each pending SSE response is answered
     * with a JSON-RPC error, and the tenant is gone so later requests get 401.
     */
    releaseTenant(tenantKey: string | undefined): void;
    private releaseAllTenants;
    private openServer;
    private log;
    private failRequest;
    /**
     * A `tools/call` response is a long-lived SSE stream. Node's bounded
     * header/request timeouts only cover receiving the request, but a socket
     * idle timeout could cut a long call, so this request alone runs without
     * one and the socket's previous budget is restored when the call ends.
     */
    private extendSocketForStream;
    private handleRequest;
    private answerRequest;
    /**
     * One `tools/call` as an SSE stream. The call signal fuses the tenant
     * controller (revocation) with a per-call controller (client disconnect),
     * so either event reaches the DSH tool execution through `signal`.
     */
    private handleToolCall;
}

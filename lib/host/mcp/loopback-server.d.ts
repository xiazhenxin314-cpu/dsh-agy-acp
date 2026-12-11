/**
 * Loopback HTTP listener ownership for the MCP bridge: bounded header/request/
 * keep-alive timeouts (never disabled), `error`/`clientError` handlers that
 * cannot crash the host, tracked sockets so an awaited `close()` settles even
 * with open keep-alive connections, and stable log context that never carries
 * request headers or bearer tokens.
 *
 * Why the timeouts stay bounded: Node enforces `headersTimeout` and
 * `requestTimeout` only while a request is being received, so a long
 * `text/event-stream` response already being written is not cut by them (the
 * bridge's SSE call path additionally clears the socket idle budget for just
 * that request). `keepAliveTimeout` only applies between requests.
 *
 * @module host/mcp/loopback-server
 */
import { type IncomingMessage, type Server, type ServerResponse } from 'node:http';
export interface LoopbackServerOptions {
    readonly onRequest: (req: IncomingMessage, res: ServerResponse) => void;
    /** Stable context only; the bridge adds no headers or tokens here. */
    readonly log: (message: string) => void;
    readonly label?: string;
    readonly headersTimeoutMs: number;
    readonly requestTimeoutMs: number;
    readonly keepAliveTimeoutMs: number;
}
export interface LoopbackServer {
    readonly server: Server;
    readonly port: number;
    /** Resolves after `server.close()` fired and tracked sockets are gone. */
    close(): Promise<void>;
}
export declare function describeError(error: unknown): string;
export declare function openLoopbackServer(options: LoopbackServerOptions): Promise<LoopbackServer>;

/**
 * Handles `/api/agy-acp/auth/*` HTTP routes (status, login, callback, logout).
 *
 * Every entry is reached through the owner-only admission in `api.ts`. This
 * module validates shape and answers sanitized public errors only: a Host or
 * child-process failure may carry credentials or login output that must never
 * reach the Client.
 *
 * @module host/routes/auth-routes
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { type ApiRouteDeps, type WebRoutePeer } from './helpers.js';
export declare function handleAgyAuthRoutes(req: IncomingMessage, res: ServerResponse, pathname: string, url: URL, deps: ApiRouteDeps, peer?: WebRoutePeer): Promise<boolean>;

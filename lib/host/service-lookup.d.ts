/**
 * Safely reads a Cordis service from `ctx` (or `agent.ctx`) without triggering
 * `cannot get property "<name>" without inject` when the service is optional
 * or accessed inside a narrower `ctx.inject(...)` scope. Falls back to plain
 * property lookup for lightweight test doubles without `.get()`.
 */
export declare function getOptionalService<T>(ctx: unknown, name: string): T | undefined;

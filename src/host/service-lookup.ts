/**
 * Safely reads a Cordis service from `ctx` (or `agent.ctx`) without triggering
 * `cannot get property "<name>" without inject` when the service is optional
 * or accessed inside a narrower `ctx.inject(...)` scope. Falls back to plain
 * property lookup for lightweight test doubles without `.get()`.
 */
export function getOptionalService<T>(ctx: unknown, name: string): T | undefined {
  if (!ctx || typeof ctx !== 'object') return undefined
  const withGet = ctx as { get?: (key: string) => unknown }
  if (typeof withGet.get === 'function') {
    try {
      return withGet.get(name) as T | undefined
    } catch {
      return undefined
    }
  }
  return (ctx as Record<string, unknown>)[name] as T | undefined
}

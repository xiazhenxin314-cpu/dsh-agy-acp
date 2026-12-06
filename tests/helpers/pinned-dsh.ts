/**
 * Real pinned DSH validators the lockfile already carries transitively.
 * Resolved from the installed `@deepseek-ai/dsh-session` so tests never
 * depend on a hoisted layout or on a second copy of the runtime.
 */
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

const require = createRequire(import.meta.url)
const fromSession = createRequire(require.resolve('@deepseek-ai/dsh-session'))

export interface FormatEvent { readonly type: string; readonly seq: number; readonly time: number; readonly data: unknown; readonly ignorable?: true; readonly surfaceOp?: unknown }
export interface FormatArtifact { readonly header: Record<string, unknown>; readonly inheritedEventCount: number; readonly events: readonly FormatEvent[] }
export interface PinnedFormatValidators {
  restoreReleasedV4Artifact: (artifact: FormatArtifact, known: ReadonlySet<string>) => unknown
  assertReleasedV4Relationships: (artifact: FormatArtifact, known: ReadonlySet<string>) => void
}

export async function loadPinnedFormatValidators(): Promise<PinnedFormatValidators> {
  const resolved = fromSession.resolve('@deepseek-ai/dsh-session-format-v3-to-v4')
  return await import(pathToFileURL(resolved).href) as PinnedFormatValidators
}

export interface TurnTokenUsageRoute { readonly provider: string; readonly model: string }

/** The exact accounting the pinned native derivation discloses for one turn. */
export interface TurnTokenUsage {
  readonly uncachedInputTokens: number
  readonly outputTokens: number
  readonly totalTokens: number
  readonly cacheReadTokens?: number
  readonly cacheWriteTokens?: number
  readonly reasoningTokens?: number
  readonly routes?: readonly TurnTokenUsageRoute[]
}

export interface PinnedTurnUsage {
  deriveTurnTokenUsage: (events: readonly unknown[]) => TurnTokenUsage | undefined
}

/** Resolve one pinned specifier: the installed runtime first, then the explicit pin. */
async function importPinned(specifier: string): Promise<unknown> {
  const candidates = [() => fromSession.resolve(specifier), () => require.resolve(specifier)]
  let lastError: unknown
  for (const resolve of candidates) {
    try {
      return await import(pathToFileURL(resolve()).href)
    } catch (error: unknown) {
      lastError = error
    }
  }
  throw new Error(`dsh-agy-acp tests: cannot resolve pinned ${specifier}`, { cause: lastError })
}

/**
 * The real native turn accounting the pinned runtime derives from durable events.
 * Resolved transitively from the installed runtime when it already carries it, and
 * from the explicit test-only pin otherwise; never a local reimplementation.
 */
export async function loadPinnedTurnUsage(): Promise<PinnedTurnUsage> {
  return await importPinned('@deepseek-ai/dsh-token-meter/client') as PinnedTurnUsage
}

/** Build the artifact shape the native JSONL reader hands to the format catalog. */
export function artifactOf(session: { header: unknown; inheritedEventCount: number; snapshotEvents(): readonly unknown[] }, events: readonly unknown[] = session.snapshotEvents()): FormatArtifact {
  return { header: session.header as FormatArtifact['header'], inheritedEventCount: session.inheritedEventCount, events: events as FormatEvent[] }
}

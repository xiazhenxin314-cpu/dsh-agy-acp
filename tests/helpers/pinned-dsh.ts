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

/** Build the artifact shape the native JSONL reader hands to the format catalog. */
export function artifactOf(session: { header: unknown; inheritedEventCount: number; snapshotEvents(): readonly unknown[] }, events: readonly unknown[] = session.snapshotEvents()): FormatArtifact {
  return { header: session.header as FormatArtifact['header'], inheritedEventCount: session.inheritedEventCount, events: events as FormatEvent[] }
}

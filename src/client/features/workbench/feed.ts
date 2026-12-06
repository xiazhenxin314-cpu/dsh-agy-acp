/**
 * One polling owner per session for the workbench snapshot.
 *
 * The right-sidebar panel and the header launcher both read this store, so a
 * session with both surfaces mounted issues a single `/workbench` poll instead
 * of two competing poll loops (the route reads brain state synchronously).
 * Consumers only demand polling while their surface is visible; the last
 * subscriber unmount drops the entry.
 *
 * @module client/features/workbench/feed
 */
import { useCallback, useEffect, useSyncExternalStore } from 'react'
import type { AgyWorkbenchSnapshot } from '../../../shared/contracts.js'
import { fetchWorkbenchSnapshot, workbenchSnapshotsEqual } from './api.js'

const POLL_INTERVAL_MS = 3000

export interface WorkbenchFeedView {
  readonly snapshot: AgyWorkbenchSnapshot | undefined
  readonly loading: boolean
  readonly error: string | null
  readonly loaded: boolean
}

const EMPTY_VIEW: WorkbenchFeedView = { snapshot: undefined, loading: false, error: null, loaded: false }

interface FeedEntry {
  view: WorkbenchFeedView
  subscribers: Set<() => void>
  pollOwners: number
  timer: ReturnType<typeof setInterval> | undefined
  controller: AbortController | undefined
}

const feeds = new Map<string, FeedEntry>()

function getEntry(sessionId: string): FeedEntry {
  let entry = feeds.get(sessionId)
  if (!entry) {
    entry = { view: EMPTY_VIEW, subscribers: new Set(), pollOwners: 0, timer: undefined, controller: undefined }
    feeds.set(sessionId, entry)
  }
  return entry
}

type FeedPatch = {
  snapshot?: AgyWorkbenchSnapshot | undefined
  loading?: boolean
  error?: string | null
  loaded?: boolean
}

function publish(entry: FeedEntry, patch: FeedPatch): void {
  const next: WorkbenchFeedView = {
    snapshot: 'snapshot' in patch ? patch.snapshot : entry.view.snapshot,
    loading: patch.loading ?? entry.view.loading,
    error: 'error' in patch ? (patch.error ?? null) : entry.view.error,
    loaded: patch.loaded ?? entry.view.loaded,
  }
  if (
    next.snapshot === entry.view.snapshot
    && next.loading === entry.view.loading
    && next.error === entry.view.error
    && next.loaded === entry.view.loaded
  ) return
  entry.view = next
  for (const listener of [...entry.subscribers]) listener()
}

async function refreshEntry(sessionId: string, entry: FeedEntry): Promise<void> {
  entry.controller?.abort()
  const controller = new AbortController()
  entry.controller = controller
  publish(entry, { loading: !entry.view.loaded })
  try {
    const next = await fetchWorkbenchSnapshot(sessionId, controller.signal)
    // Compare against the controller captured for THIS request: a superseded
    // response must never overwrite a newer snapshot.
    if (entry.controller !== controller || controller.signal.aborted) return
    entry.controller = undefined
    const patch: FeedPatch = { loading: false, error: null, loaded: true }
    if (!workbenchSnapshotsEqual(entry.view.snapshot, next)) patch.snapshot = next
    publish(entry, patch)
  } catch (error) {
    if (entry.controller !== controller || controller.signal.aborted) return
    entry.controller = undefined
    publish(entry, {
      loading: false,
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

function stopPolling(entry: FeedEntry): void {
  if (entry.timer !== undefined) {
    clearInterval(entry.timer)
    entry.timer = undefined
  }
  entry.controller?.abort()
  entry.controller = undefined
}

function releaseEntry(sessionId: string): void {
  const entry = feeds.get(sessionId)
  if (!entry) return
  if (entry.subscribers.size > 0 || entry.pollOwners > 0) return
  stopPolling(entry)
  feeds.delete(sessionId)
}

export interface WorkbenchFeed extends WorkbenchFeedView {
  readonly refresh: () => void
}

export function useWorkbenchFeed(
  sessionId: string | undefined,
  polling: boolean,
  enabled = true,
): WorkbenchFeed {
  // A disabled surface must not read the workbench at all (the host route
  // reads brain state synchronously), so an empty key disables the store.
  const key = enabled && sessionId && sessionId.length > 0 ? sessionId : ''

  const subscribe = useCallback((listener: () => void) => {
    if (!key) return () => {}
    const entry = getEntry(key)
    entry.subscribers.add(listener)
    return () => {
      entry.subscribers.delete(listener)
      releaseEntry(key)
    }
  }, [key])

  const getSnapshot = useCallback(() => (key ? feeds.get(key)?.view ?? EMPTY_VIEW : EMPTY_VIEW), [key])

  const view = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)

  // Cold read for a consumer that does not poll (for example a hidden panel).
  useEffect(() => {
    if (!key || polling) return undefined
    const entry = getEntry(key)
    if (!entry.view.loaded && entry.controller === undefined) void refreshEntry(key, entry)
    return () => releaseEntry(key)
  }, [key, polling])

  // Polling is refcounted across consumers; only one interval per session.
  useEffect(() => {
    if (!key || !polling) return undefined
    const entry = getEntry(key)
    entry.pollOwners += 1
    if (entry.timer === undefined) {
      entry.timer = setInterval(() => { void refreshEntry(key, entry) }, POLL_INTERVAL_MS)
    }
    void refreshEntry(key, entry)
    return () => {
      entry.pollOwners = Math.max(0, entry.pollOwners - 1)
      if (entry.pollOwners === 0) stopPolling(entry)
      releaseEntry(key)
    }
  }, [key, polling])

  const refresh = useCallback(() => {
    if (!key) return
    void refreshEntry(key, getEntry(key))
  }, [key])

  return { ...view, refresh }
}

/** Minimal external-store face usable by React and Cordis-owned effects. */
export function createState<T>(initial: T) {
  let snapshot = initial
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    set(value: T) {
      if (Object.is(snapshot, value)) return
      snapshot = value
      for (const listener of listeners) listener()
    },
  }
}

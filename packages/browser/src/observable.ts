export interface Observable<T> {
  /** Returns the same object until something changes. */
  get(): T
  /** Calls `listener` now and after every change. Returns a function that stops this. */
  subscribe(listener: (value: T) => void): () => void
}

export function createObservable<T extends object>(initial: T) {
  let value = initial
  const listeners = new Set<(value: T) => void>()

  function tell(listener: (value: T) => void): void {
    try {
      listener(value)
    } catch (error) {
      // A mistake in the page must not stop an order that is on its way.
      console.error(error)
    }
  }

  return {
    get: () => value,
    set(next: T): void {
      value = next
      for (const listener of [...listeners]) if (listeners.has(listener)) tell(listener)
    },
    subscribe(listener: (value: T) => void) {
      // The same function can subscribe twice, so each call gets its own entry.
      const entry = (next: T) => { listener(next) }
      listeners.add(entry)
      tell(entry)
      return () => { listeners.delete(entry) }
    },
  }
}

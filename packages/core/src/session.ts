import { fail, ok, type Result } from './errors.ts'
import { within } from './time.ts'
import { cartOwner } from './token.ts'

export interface OrderRef {
  id: number
  key: string
}

export interface Session {
  /** Identifies the session. Token refreshes keep it. */
  id: string
  /** The server renews this token, so it changes while the session stays the same. */
  token: string
  /** Changes with every write. Storage compares it. */
  revision: string
  cartRevision: string
  attempt?: {
    id: string
    revision: string
    gateway: string
    ref?: OrderRef
  }
}

/**
 * `compareAndSet` must be atomic across tabs. It writes `next` only if the
 * stored session still has the revision of `previous`, or if both are null.
 */
export interface SessionStorage {
  read(): Promise<Session | null>
  compareAndSet(previous: Session | null, next: Session | null): Promise<boolean>
}

/** Keeps the session in memory. Use it for tests and server-side calls. */
export function createMemoryStorage(initial: Session | null = null): SessionStorage {
  let current = initial
  return {
    read: async () => current,
    compareAndSet: async (previous, next) => {
      if ((current?.revision ?? null) !== (previous?.revision ?? null)) return false
      current = next
      return true
    },
  }
}

export interface SessionStore {
  read(): Promise<Result<Session | null>>
  /** Creates a session if none exists. Otherwise it returns the existing one. */
  create(token: string): Promise<Result<{ session: Session; created: boolean }>>
  /**
   * Stores a renewed token unless another tab renewed it first. If the token
   * opens another cart, it stores nothing and reports `cart-token-expired`.
   */
  renewToken(sent: Session, token: string): Promise<Result<Session>>
}

const MAX_WRITES = 5
const STORAGE_TIMEOUT_MS = 3_000
const unavailable = () => fail('session', 'storage-unavailable')
const replaced = () => fail('session', 'session-replaced')

export function createSessionStore(storage: SessionStorage, randomId: () => string): SessionStore {
  async function read(): Promise<Result<Session | null>> {
    try {
      return ok(await within(STORAGE_TIMEOUT_MS, storage.read()))
    } catch {
      return unavailable()
    }
  }

  async function write(previous: Session | null, next: Session): Promise<Result<boolean>> {
    try {
      return ok(await within(STORAGE_TIMEOUT_MS, storage.compareAndSet(previous, next)))
    } catch {
      return unavailable()
    }
  }

  return {
    read,

    async create(token) {
      if (cartOwner(token) === null) return fail('protocol', 'invalid-cart-token')
      const session: Session = {
        id: randomId(), token, revision: randomId(), cartRevision: randomId(),
      }
      const written = await write(null, session)
      if (!written.ok) return written
      if (written.value) return ok({ session, created: true })
      const existing = await read()
      if (!existing.ok) return existing
      return existing.value ? ok({ session: existing.value, created: false }) : replaced()
    },

    async renewToken(sent, token) {
      const owner = cartOwner(token)
      if (owner === null) return fail('protocol', 'invalid-cart-token')
      // The server ignores an expired token and answers with a new, empty cart.
      if (owner !== cartOwner(sent.token)) return fail('session', 'cart-token-expired')
      for (let attempt = 0; attempt < MAX_WRITES; attempt++) {
        const current = await read()
        if (!current.ok) return current
        if (current.value?.id !== sent.id) return replaced()
        // Another tab renewed the token first. Both tokens open the same cart.
        if (current.value.token !== sent.token || current.value.token === token) return ok(current.value)
        const next: Session = { ...current.value, token, revision: randomId() }
        const written = await write(current.value, next)
        if (!written.ok) return written
        if (written.value) return ok(next)
      }
      return fail('session', 'storage-contended')
    },
  }
}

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
  /** Changes with item and coupon mutations and when another client changes them. */
  cartRevision: string
  /** Internal fingerprint of the last observed items and coupons. */
  cartContents?: string
  attempt?: Attempt
}

/** One checkout that is not finished yet. While it exists, the cart stays locked. */
export interface Attempt {
  id: string
  /** The cart revision that the customer reviewed. */
  revision: string
  /** Empty for an order that needs no payment. */
  gateway: string
  ref?: OrderRef
}

/**
 * `compareAndSet` must be atomic across tabs. It writes `next` only if the
 * stored session still has the revision of `previous`, or if both are null.
 */
export interface SessionStorage {
  read(): Promise<Session | null>
  compareAndSet(previous: Session | null, next: Session | null): Promise<boolean>
}

/** A storage adapter can throw this when stored data might hide an open attempt. */
export class SessionDamagedError extends Error {
  constructor() {
    super('The stored Tresen session is damaged.')
    this.name = 'SessionDamagedError'
  }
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
  /**
   * Marks the cart contents as changed. Call it before the request leaves. If a payment
   * attempt is open, it changes nothing and the result still contains the attempt.
   */
  rotateCart(id: string): Promise<Result<Session>>
  /** Records the contents that the server reported and rotates the revision if they differ. */
  observeContents(id: string, contents: string): Promise<Result<Session>>
  /** Removes an expired session. It keeps a session with an open payment attempt. */
  discardExpired(id: string): Promise<Result<boolean>>
  /** Locks the cart for one checkout. Only one tab can succeed. */
  reserve(id: string, attempt: Attempt): Promise<Result<Session>>
  /** Stores the order reference, if the attempt is still open. */
  attachRef(id: string, attemptId: string, ref: OrderRef): Promise<Result<Session>>
  /** Ends the attempt, if it is still open. */
  release(id: string, attemptId: string): Promise<Result<Session>>
  /** Ends the attempt together with its session, because the cart became an order. */
  retire(id: string, attemptId: string): Promise<Result<boolean>>
}

const MAX_WRITES = 5
const STORAGE_TIMEOUT_MS = 3_000
const storageError = (error: unknown) =>
  fail('session', error instanceof SessionDamagedError ? 'session-damaged' : 'storage-unavailable')
const replaced = () => fail('session', 'session-replaced')
const contended = () => fail('session', 'storage-contended')

export function createSessionStore(storage: SessionStorage, randomId: () => string): SessionStore {
  async function read(): Promise<Result<Session | null>> {
    try {
      return ok(await within(STORAGE_TIMEOUT_MS, storage.read()))
    } catch (error) {
      return storageError(error)
    }
  }

  async function write(previous: Session | null, next: Session | null): Promise<Result<boolean>> {
    try {
      return ok(await within(STORAGE_TIMEOUT_MS, storage.compareAndSet(previous, next)))
    } catch (error) {
      return storageError(error)
    }
  }

  /** Applies a change to the latest stored session. If `change` returns its input, nothing is written. */
  async function update(id: string, change: (current: Session) => Session): Promise<Result<Session>> {
    for (let attempt = 0; attempt < MAX_WRITES; attempt++) {
      const current = await read()
      if (!current.ok) return current
      if (current.value?.id !== id) return replaced()
      const changed = change(current.value)
      if (changed === current.value) return ok(changed)
      const next: Session = { ...changed, revision: randomId() }
      const written = await write(current.value, next)
      if (!written.ok) return written
      if (written.value) return ok(next)
    }
    return contended()
  }

  /** Removes the session if `isObsolete` accepts it. */
  async function remove(id: string, isObsolete: (current: Session) => boolean): Promise<Result<boolean>> {
    for (let attempt = 0; attempt < MAX_WRITES; attempt++) {
      const current = await read()
      if (!current.ok) return current
      if (current.value?.id !== id) return ok(true)
      if (!isObsolete(current.value)) return ok(false)
      const written = await write(current.value, null)
      if (!written.ok) return written
      if (written.value) return ok(true)
    }
    return contended()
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
      // If another tab renewed the token first, both tokens open the same cart.
      return update(sent.id, (current) =>
        current.token === sent.token && token !== sent.token ? { ...current, token } : current)
    },

    rotateCart: (id) => update(id, (current) =>
      current.attempt ? current : { ...current, cartRevision: randomId() }),

    observeContents: (id, contents) => update(id, (current) => {
      if (current.cartContents === contents) return current
      const cartRevision = current.cartContents === undefined ? current.cartRevision : randomId()
      return { ...current, cartContents: contents, cartRevision }
    }),

    discardExpired: (id) => remove(id, (current) => !current.attempt),
    retire: (id, attemptId) => remove(id, (current) => current.attempt?.id === attemptId),

    async reserve(id, attempt) {
      const reserved = await update(id, (current) =>
        current.attempt || current.cartRevision !== attempt.revision ? current : { ...current, attempt })
      if (!reserved.ok) return reserved
      if (reserved.value.attempt?.id === attempt.id) return reserved
      return reserved.value.attempt ? fail('busy', 'attempt-open') : fail('conflict', 'cart-changed')
    },

    attachRef: (id, attemptId, ref) => update(id, (current) =>
      current.attempt?.id === attemptId ? { ...current, attempt: { ...current.attempt, ref } } : current),

    release: (id, attemptId) => update(id, (current) => {
      if (current.attempt?.id !== attemptId) return current
      const { attempt: _ended, ...rest } = current
      return rest
    }),
  }
}

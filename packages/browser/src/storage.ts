import { SessionDamagedError, type OrderRef, type Session, type SessionStorage } from '@tresen/core'

export const SESSION_KEY = 'tresen:session'
const SESSION_LOCK = 'tresen:session'

type Area = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
type Locks = Pick<LockManager, 'request'>

const nonempty = (value: unknown) => typeof value === 'string' && value !== ''

/** Throws for damaged content, because it can hide an open payment. */
export function parseSession(text: string | null): Session | null {
  if (text === null) return null
  let value: Partial<Session> | null
  try {
    value = JSON.parse(text) as Partial<Session> | null
  } catch {
    throw new SessionDamagedError()
  }
  if (!value || ![value.id, value.token, value.revision, value.cartRevision].every(nonempty)
    || (value.cartContents !== undefined && typeof value.cartContents !== 'string')) throw new SessionDamagedError()
  const { attempt } = value
  if (attempt !== undefined) {
    if (!attempt || !nonempty(attempt.id) || !nonempty(attempt.revision) || typeof attempt.gateway !== 'string') {
      throw new SessionDamagedError()
    }
    const { ref } = attempt
    if (ref !== undefined && (!ref || !Number.isSafeInteger(ref.id) || ref.id <= 0 || !nonempty(ref.key))) {
      throw new SessionDamagedError()
    }
  }
  return value as Session
}

/**
 * Shares the session between the tabs of one browser. Browsers offer locks only on HTTPS and
 * on localhost. Without them, every write fails, so no order can start.
 */
export function createBrowserStorage(area: Area, locks: Locks | undefined, onOrder: (ref: OrderRef) => void): SessionStorage {
  const load = () => parseSession(area.getItem(SESSION_KEY))
  return {
    read: async () => load(),
    async compareAndSet(previous, next) {
      if (!locks) throw new Error('Tresen needs the Web Locks API, which works only on HTTPS and on localhost.')
      return locks.request(SESSION_LOCK, () => {
        if ((load()?.revision ?? null) !== (previous?.revision ?? null)) return false
        // The order belongs to the open attempt, so this tab needs it also if the storage is full.
        if (next?.attempt?.ref) onOrder(next.attempt.ref)
        if (next) area.setItem(SESSION_KEY, JSON.stringify(next))
        else area.removeItem(SESSION_KEY)
        return true
      })
    },
  }
}

/** Changes only if another tab changed something visible. Every read renews the token, so the token does not count. */
export function fingerprint(text: string | null): string {
  try {
    const session = parseSession(text)
    return session ? [session.id, session.cartRevision, session.attempt?.id].join() : ''
  } catch {
    return 'damaged'
  }
}

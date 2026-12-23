import { errorFromResponse, fail, ok, type Delivery, type Result, type TresenError } from './errors.ts'
import { createQueue } from './queue.ts'
import type { Session, SessionStore } from './session.ts'
import { within } from './time.ts'

export interface TransportOptions {
  /** Absolute URL of the Store API, for example https://shop.example/wp-json/wc/store/v1 */
  storeApi: URL
  fetch: typeof fetch
  sessions: SessionStore
  readTimeoutMs?: number
  /** The caller gets a timeout after this time. Later requests wait up to twice as long. */
  writeTimeoutMs?: number
}

export interface ReadFailure {
  ok: false
  error: TresenError
  /** The parsed reply. A 409 can carry the current cart here. */
  body?: unknown
}

export interface WriteFailure extends ReadFailure {
  delivery: Delivery
}

export type ReadResult<T> = { ok: true; value: T } | ReadFailure
export type WriteResult<T> = { ok: true; value: T } | WriteFailure
export type Parse<T> = (body: unknown) => Result<T>
export type LateHandler<T> = (result: WriteResult<T>) => void | Promise<void>

/** Requests of one task. They run before the next task starts. */
export interface Requests {
  read<T>(path: string, parse: Parse<T>): Promise<ReadResult<T>>
  /**
   * Sends a write once. `onLate` receives a reply that arrives after the timeout.
   * Later requests wait for it, so it must not wait for another request.
   * Another tab can replace the session at any time. `accepts` sees the session whose token
   * this write uses. If it returns false, nothing is sent.
   */
  write<T>(
    path: string, body: unknown, parse: Parse<T>, onLate?: LateHandler<T>, accepts?: (session: Session) => boolean,
  ): Promise<WriteResult<T>>
}

export interface Transport {
  /** Runs one task at a time, so a task can read and then write without interference. */
  run<T>(task: (requests: Requests) => Promise<T>): Promise<T>
}

interface Reply {
  status: number
  token: string | null
  body: unknown
}

const RETRYABLE = new Set([502, 503, 504])
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])
const PATH = /^(?:\/[a-z0-9_-]+)+$/

/** Checks a base URL and removes trailing slashes. */
export function baseUrl(name: string, url: URL): string {
  const local = url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname)
  if (url.protocol !== 'https:' && !local) throw new TypeError(`${name} must use HTTPS`)
  if (url.username || url.password || url.search || url.hash) {
    throw new TypeError(`${name} must not contain credentials, a query or a fragment`)
  }
  return url.href.replace(/\/+$/, '')
}

function assertPath(path: string): void {
  if (!PATH.test(path)) throw new TypeError(`invalid Store API path: ${path}`)
}

const succeeded = (reply: Reply): boolean => reply.status >= 200 && reply.status < 300

function interpret<T>(reply: Reply, parse: Parse<T>): ReadResult<T> {
  if (succeeded(reply)) return parse(reply.body)
  return { ok: false, error: errorFromResponse(reply.status, reply.body), body: reply.body }
}

function deliveryOf(status: number): Delivery {
  return status >= 400 && status < 500 && status !== 408 ? 'rejected' : 'unknown'
}

export function createTransport(options: TransportOptions): Transport {
  const base = baseUrl('storeApi', options.storeApi)
  const { fetch, sessions, readTimeoutMs = 10_000, writeTimeoutMs = 30_000 } = options
  const enqueue = createQueue()

  async function exchange(
    path: string, token: string | null, signal: AbortSignal, write?: { body: unknown },
  ): Promise<Result<Reply>> {
    let response: Response
    let text: string
    try {
      response = await fetch(`${base}${path}`, {
        method: write ? 'POST' : 'GET',
        headers: {
          Accept: 'application/json',
          ...(token ? { 'Cart-Token': token } : {}),
          ...(write ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(write ? { body: JSON.stringify(write.body) } : {}),
        cache: 'no-store',
        // The cart token identifies the guest. A cookie could select another cart.
        credentials: 'omit',
        // A followed redirect can turn a POST into a GET.
        redirect: 'error',
        signal,
      })
      text = await response.text()
    } catch {
      return fail('transport', 'network')
    }
    const reply = { status: response.status, token: response.headers.get('Cart-Token') || null }
    try {
      return ok({ ...reply, body: JSON.parse(text) as unknown })
    } catch {
      return response.ok
        ? fail('protocol', 'invalid-json', { status: response.status })
        : ok({ ...reply, body: undefined })
    }
  }

  /** Waits for a pending exchange. If the time runs out, it calls `onTimeout`. */
  async function bounded(
    pending: Promise<Result<Reply>>, milliseconds: number, onTimeout: () => void,
  ): Promise<Result<Reply>> {
    const guarded = pending.then((value) => () => value, (error: unknown) => () => { throw error })
    const settled = await within(milliseconds, guarded).catch(() => null)
    if (settled) return settled()
    onTimeout()
    return fail('transport', 'timeout')
  }

  async function get(path: string, token: string | null): Promise<Result<Reply>> {
    const once = () => {
      const controller = new AbortController()
      return bounded(exchange(path, token, controller.signal), readTimeoutMs, () => controller.abort())
    }
    const first = await once()
    const transient = first.ok ? RETRYABLE.has(first.value.status) : first.error.kind === 'transport'
    return transient ? once() : first
  }

  /** Makes sure that a reply belongs to the session that sent the request. */
  async function settle<T>(sent: Session, reply: Reply, parse: Parse<T>): Promise<ReadResult<T>> {
    const current = reply.token ? await sessions.renewToken(sent, reply.token) : await sessions.read()
    if (current.ok && current.value?.id !== sent.id) {
      return { ...fail('session', 'session-replaced'), body: reply.body }
    }
    // If only the storage failed, the old token still works and the reply is valid.
    const discard = !current.ok
      && current.error.code !== 'storage-unavailable' && current.error.code !== 'storage-contended'
    return discard ? { ...current, body: reply.body } : interpret(reply, parse)
  }

  /** Starts a session from a tokenless read. */
  async function start(reply: Reply): Promise<Result<{ session: Session; created: boolean }>> {
    if (!succeeded(reply)) return { ok: false, error: errorFromResponse(reply.status, reply.body) }
    // Browsers hide this header unless the server lists it in Access-Control-Expose-Headers.
    if (!reply.token) return fail('protocol', 'missing-cart-token')
    return sessions.create(reply.token)
  }

  async function readWith<T>(session: Session, path: string, parse: Parse<T>): Promise<ReadResult<T>> {
    const reply = await get(path, session.token)
    return reply.ok ? settle(session, reply.value, parse) : reply
  }

  async function sessionForWrite(): Promise<Result<Session>> {
    const stored = await sessions.read()
    if (!stored.ok) return stored
    if (stored.value) return ok(stored.value)
    const reply = await get('/cart', null)
    if (!reply.ok) return reply
    const started = await start(reply.value)
    return started.ok ? ok(started.value.session) : started
  }

  async function settleWrite<T>(
    session: Session, reply: Result<Reply>, parse: Parse<T>,
  ): Promise<WriteResult<T>> {
    if (!reply.ok) return { ...reply, delivery: 'unknown' }
    const result = await settle(session, reply.value, parse)
    return result.ok ? result : { ...result, delivery: deliveryOf(reply.value.status) }
  }

  async function read<T>(path: string, parse: Parse<T>): Promise<ReadResult<T>> {
    assertPath(path)
    const stored = await sessions.read()
    if (!stored.ok) return stored
    if (stored.value) return readWith(stored.value, path, parse)

    const reply = await get(path, null)
    if (!reply.ok) return reply
    const started = await start(reply.value)
    if (!started.ok) return started
    // If another tab started a session first, this reply shows an abandoned cart.
    return started.value.created
      ? interpret(reply.value, parse)
      : readWith(started.value.session, path, parse)
  }

  async function write<T>(
    hold: (until: Promise<unknown>) => void,
    path: string, body: unknown, parse: Parse<T>, onLate?: LateHandler<T>, accepts?: (session: Session) => boolean,
  ): Promise<WriteResult<T>> {
    assertPath(path)
    const session = await sessionForWrite()
    if (!session.ok) return { ...session, delivery: 'not-sent' }
    if (accepts && !accepts(session.value)) return { ...fail('session', 'session-replaced'), delivery: 'not-sent' }

    const controller = new AbortController()
    const pending = exchange(path, session.value.token, controller.signal, { body })
    const reply = await bounded(pending, writeTimeoutMs, () => {
      // The server may still work on this write, so later tasks wait for it.
      hold(bounded(pending, writeTimeoutMs, () => controller.abort()).then(async (late) => {
        if (!late.ok) return
        const result = await settleWrite(session.value, late, parse)
        await onLate?.(result)
      }))
    })
    return settleWrite(session.value, reply, parse)
  }

  return {
    run: (task) => enqueue((hold) => task({
      read,
      write: (path, body, parse, onLate, accepts) => write(hold, path, body, parse, onLate, accepts),
    })),
  }
}

import { errorFromResponse, fail, ok, type Result, type TresenError } from './errors.ts'
import { createQueue } from './queue.ts'
import { createSessionStore, type Session, type SessionStorage } from './session.ts'
import { within } from './time.ts'

export interface TransportOptions {
  /** Absolute URL of the Store API, for example https://shop.example/wp-json/wc/store/v1 */
  storeApi: URL
  fetch: typeof fetch
  session: SessionStorage
  randomId: () => string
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
  /**
   * `not-sent`: the write never left. `rejected`: the server answered this request with a
   * 4xx status, which says nothing about earlier requests. A checkout must also read `code`.
   * `unknown`: the server may have applied the write, so refresh before another try.
   */
  delivery: 'not-sent' | 'rejected' | 'unknown'
}

export type ReadResult<T> = { ok: true; value: T } | ReadFailure
export type WriteResult<T> = { ok: true; value: T } | WriteFailure
export type Parse<T> = (body: unknown) => Result<T>
export type LateHandler<T> = (result: WriteResult<T>) => void | Promise<void>

export interface Transport {
  read<T>(path: string, parse: Parse<T>): Promise<ReadResult<T>>
  /**
   * Sends a write once. `onLate` receives a reply that arrives after the timeout.
   * Later requests wait for it, so it must not wait for another request.
   */
  write<T>(
    path: string, body: unknown, parse: Parse<T>, onLate?: LateHandler<T>,
  ): Promise<WriteResult<T>>
}

interface Reply {
  status: number
  token: string | null
  body: unknown
}

const RETRYABLE = new Set([502, 503, 504])
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])
const PATH = /^(?:\/[a-z0-9_-]+)+$/

function baseUrl(storeApi: URL): string {
  const local = storeApi.protocol === 'http:' && LOCAL_HOSTS.has(storeApi.hostname)
  if (storeApi.protocol !== 'https:' && !local) throw new TypeError('storeApi must use HTTPS')
  if (storeApi.username || storeApi.password || storeApi.search || storeApi.hash) {
    throw new TypeError('storeApi must not contain credentials, a query or a fragment')
  }
  return storeApi.href.replace(/\/+$/, '')
}

function assertPath(path: string): void {
  if (!PATH.test(path)) throw new TypeError(`invalid Store API path: ${path}`)
}

const succeeded = (reply: Reply): boolean => reply.status >= 200 && reply.status < 300

function interpret<T>(reply: Reply, parse: Parse<T>): ReadResult<T> {
  if (succeeded(reply)) return parse(reply.body)
  return { ok: false, error: errorFromResponse(reply.status, reply.body), body: reply.body }
}

function deliveryOf(status: number): WriteFailure['delivery'] {
  return status >= 400 && status < 500 && status !== 408 ? 'rejected' : 'unknown'
}

export function createTransport(options: TransportOptions): Transport {
  const base = baseUrl(options.storeApi)
  const { fetch, readTimeoutMs = 10_000, writeTimeoutMs = 30_000 } = options
  const sessions = createSessionStore(options.session, options.randomId)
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

  return {
    read: (path, parse) => enqueue(async () => {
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
    }),

    write: <T>(path: string, body: unknown, parse: Parse<T>, onLate?: LateHandler<T>) =>
      enqueue<WriteResult<T>>(async (hold) => {
        assertPath(path)
        const session = await sessionForWrite()
        if (!session.ok) return { ...session, delivery: 'not-sent' }

        const controller = new AbortController()
        const pending = exchange(path, session.value.token, controller.signal, { body })
        const reply = await bounded(pending, writeTimeoutMs, () => {
          // The server may still work on this write, so later requests wait for it.
          hold(bounded(pending, writeTimeoutMs, () => controller.abort()).then(async (late) => {
            if (!late.ok) return
            const result = await settleWrite(session.value, late, parse)
            await onLate?.(result)
          }))
        })
        return settleWrite(session.value, reply, parse)
      }),
  }
}

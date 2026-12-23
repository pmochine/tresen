import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ok } from '../src/errors.ts'
import { createMemoryStorage, createSessionStore, type Session, type SessionStorage } from '../src/session.ts'
import { createTransport, type Requests } from '../src/transport.ts'
import { cartToken } from './tokens.ts'

const [t0, t1, t2, other] = [0, 1, 2, 3].map((serial) => cartToken('t_1', serial)) as [string, string, string, string]
const foreign = cartToken('t_2')

interface Call { method: string; url: string; token: string | null; init: RequestInit }
type Handler = (call: Call) => Response | Promise<Response>

const session: Session = { id: 's', token: t0, revision: 'r0', cartRevision: 'c0' }
const accept = (body: unknown) => ok(body)
const reply = (body: unknown, token?: string, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: token ? { 'Cart-Token': token } : {} })

function setup(handlers: Handler[], storage: SessionStorage = createMemoryStorage(session)) {
  const calls: Call[] = []
  let id = 0
  const fetch = (async (input: string, init: RequestInit = {}) => {
    const call = {
      method: init.method ?? 'GET', url: input, token: new Headers(init.headers).get('Cart-Token'), init,
    }
    calls.push(call)
    const handler = handlers[calls.length - 1]
    if (!handler) throw new Error('unexpected request')
    return handler(call)
  }) as typeof globalThis.fetch
  const { run } = createTransport({
    storeApi: new URL('https://shop.example/wp-json/wc/store/v1/'),
    fetch, sessions: createSessionStore(storage, () => `id-${++id}`), readTimeoutMs: 100, writeTimeoutMs: 200,
  })
  const transport: Requests = {
    read: (...args) => run((requests) => requests.read(...args)),
    write: (...args) => run((requests) => requests.write(...args)),
  }
  return { transport, calls, storage }
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

const networkError: Handler = () => { throw new TypeError('failed') }
const hang: Handler = () => new Promise(() => undefined)

describe('requests', () => {
  it('sends the token without cookies, caching or redirects', async () => {
    const { transport, calls } = setup([() => reply({ a: 1 })])
    expect(await transport.write('/cart/add-item', { id: 7 }, accept)).toEqual({ ok: true, value: { a: 1 } })
    expect(calls[0]).toMatchObject({
      method: 'POST', url: 'https://shop.example/wp-json/wc/store/v1/cart/add-item', token: t0,
      init: { cache: 'no-store', credentials: 'omit', redirect: 'error', body: '{"id":7}' },
    })
  })

  it.each(['http://shop.example/', 'https://u:p@shop.example/', 'https://shop.example/?rest_route=/wc/store/v1'])(
    'rejects the base URL %s', (url) => {
      expect(() => createTransport({
        storeApi: new URL(url), fetch, sessions: createSessionStore(createMemoryStorage(), () => ''),
      })).toThrow(TypeError)
    },
  )
})

describe('session start', () => {
  it('uses one request for the first read', async () => {
    const { transport, calls, storage } = setup([() => reply({}, t1)], createMemoryStorage())
    expect(await transport.read('/cart', accept)).toMatchObject({ ok: true })
    expect(calls).toHaveLength(1)
    expect(calls[0]?.token).toBeNull()
    expect(await storage.read()).toMatchObject({ token: t1 })
  })

  it('gets a token before the first write', async () => {
    const { transport, calls } = setup([() => reply({}, t1), () => reply({}, t1)], createMemoryStorage())
    await transport.write('/cart/add-item', {}, accept)
    expect(calls.map((call) => [call.method, call.token])).toEqual([['GET', null], ['POST', t1]])
  })

  it('switches to the session that another tab created first', async () => {
    const storage = createMemoryStorage()
    const { transport, calls } = setup([
      async () => { await storage.compareAndSet(null, session); return reply({ cart: 'abandoned' }, t1) },
      () => reply({ cart: 'shared' }),
    ], storage)
    expect(await transport.read('/cart', accept)).toEqual({ ok: true, value: { cart: 'shared' } })
    expect(calls[1]?.token).toBe(t0)
  })

  it('writes to the session that another tab created first', async () => {
    const storage = createMemoryStorage()
    const { transport, calls } = setup([
      async () => { await storage.compareAndSet(null, session); return reply({}, foreign) },
      () => reply({}),
    ], storage)
    await transport.write('/a', {}, accept)
    expect(calls[1]).toMatchObject({ method: 'POST', token: t0 })
  })

  it('reports a token header that the browser cannot see', async () => {
    const { transport } = setup([() => reply({})], createMemoryStorage())
    expect(await transport.read('/cart', accept)).toMatchObject({ ok: false, error: { code: 'missing-cart-token' } })
  })
})

describe('retries', () => {
  it.each([['network error', networkError], ['503', () => reply({}, undefined, 503)]] satisfies [string, Handler][])(
    'retries a read once after a %s', async (_name, handler) => {
      const { transport, calls } = setup([handler, () => reply({ a: 1 })])
      expect(await transport.read('/cart', accept)).toEqual({ ok: true, value: { a: 1 } })
      expect(calls).toHaveLength(2)
    },
  )

  it('stops after the second failed read', async () => {
    const { transport, calls } = setup([networkError, networkError, () => reply({})])
    expect(await transport.read('/cart', accept)).toMatchObject({ ok: false, error: { kind: 'transport', code: 'network' } })
    expect(calls).toHaveLength(2)
  })

  it.each([['network error', networkError], ['503', () => reply({}, undefined, 503)]] satisfies [string, Handler][])(
    'never replays a write after a %s', async (_name, handler) => {
      const { transport, calls } = setup([handler, () => reply({})])
      expect(await transport.write('/cart/add-item', {}, accept)).toMatchObject({ ok: false, error: { kind: 'transport' } })
      expect(calls).toHaveLength(1)
    },
  )

  it('retries a read after a timeout and aborts both requests', async () => {
    const { transport, calls } = setup([hang, hang])
    const result = transport.read('/cart', accept)
    await vi.advanceTimersByTimeAsync(200)
    expect(await result).toMatchObject({ ok: false, error: { kind: 'transport', code: 'timeout' } })
    expect(calls.map((call) => call.init.signal?.aborted)).toEqual([true, true])
  })
})

describe('slow writes', () => {
  it('reports the timeout, but keeps later requests waiting for the late reply', async () => {
    let release = () => {}
    const { transport, calls, storage } = setup([
      () => new Promise((resolve) => { release = () => resolve(reply({ late: true }, t1)) }),
      () => reply({ a: 1 }),
    ])
    const onLate = vi.fn()
    const slow = transport.write('/a', {}, accept, onLate)
    const next = transport.read('/cart', accept)
    await vi.advanceTimersByTimeAsync(199)
    expect(calls[0]?.init.signal?.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(await slow).toMatchObject({ ok: false, error: { code: 'timeout' }, delivery: 'unknown' })
    expect(calls).toHaveLength(1)
    release()
    expect(await next).toEqual({ ok: true, value: { a: 1 } })
    expect(onLate).toHaveBeenCalledExactlyOnceWith({ ok: true, value: { late: true } })
    expect(calls[1]?.token).toBe(t1)
    expect(await storage.read()).toMatchObject({ token: t1 })
  })

  it('stores a late token without a handler and survives a failing handler', async () => {
    const late = (token: string): Handler => () =>
      new Promise((resolve) => { setTimeout(() => resolve(reply({}, token)), 250) })
    const { transport, calls } = setup([late(t1), late(t2), () => reply({ a: 1 })])
    void transport.write('/a', {}, accept)
    void transport.write('/b', {}, accept, async () => { throw new Error('bug') })
    const next = transport.read('/cart', accept)
    await vi.advanceTimersByTimeAsync(500)
    expect(await next).toEqual({ ok: true, value: { a: 1 } })
    expect(calls.map((call) => call.token)).toEqual([t0, t1, t2])
  })

  it('aborts after the second limit and lets the queue continue', async () => {
    const { transport, calls } = setup([hang, () => reply({ a: 1 })])
    const onLate = vi.fn()
    void transport.write('/a', {}, accept, onLate)
    const next = transport.read('/cart', accept)
    await vi.advanceTimersByTimeAsync(399)
    expect(calls).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(await next).toEqual({ ok: true, value: { a: 1 } })
    expect(calls[0]?.init.signal?.aborted).toBe(true)
    expect(onLate).not.toHaveBeenCalled()
  })
})

describe('order and tokens', () => {
  it('sends the next request only after the previous reply, with the renewed token', async () => {
    let release = () => {}
    const { transport, calls } = setup([
      () => new Promise((resolve) => { release = () => resolve(reply({}, t1)) }),
      () => reply({}, t2),
    ])
    const first = transport.write('/a', {}, accept)
    const second = transport.write('/b', {}, accept)
    await vi.advanceTimersByTimeAsync(10)
    expect(calls).toHaveLength(1)
    release()
    await Promise.all([first, second])
    expect(calls.map((call) => call.token)).toEqual([t0, t1])
  })

  it('accepts a write when another tab renewed the token meanwhile', async () => {
    const storage = createMemoryStorage(session)
    const { transport } = setup([async () => {
      await storage.compareAndSet(session, { ...session, token: other, revision: 'r1' })
      return reply({ a: 1 }, t1)
    }], storage)
    expect(await transport.write('/a', {}, accept)).toEqual({ ok: true, value: { a: 1 } })
    expect(await storage.read()).toMatchObject({ token: other })
  })

  it.each([['with', t1], ['without', undefined]])('discards a reply %s a token after the session was replaced', async (_n, token) => {
    const storage = createMemoryStorage(session)
    const { transport } = setup([async () => {
      await storage.compareAndSet(session, { ...session, id: 'new', revision: 'r1' })
      return reply({}, token)
    }], storage)
    expect(await transport.read('/cart', accept)).toMatchObject({ ok: false, error: { code: 'session-replaced' } })
  })

  it('does not report a successful write as failed when storage breaks', async () => {
    const memory = createMemoryStorage(session)
    const { transport } = setup([() => reply({ a: 1 }, t1)], {
      read: memory.read, compareAndSet: async () => { throw new Error('quota') },
    })
    expect(await transport.write('/a', {}, accept)).toEqual({ ok: true, value: { a: 1 } })
  })

  it('accepts the reply when other tabs keep the storage busy', async () => {
    const { transport } = setup([() => reply({ a: 1 }, t1)], { read: async () => session, compareAndSet: async () => false })
    expect(await transport.write('/a', {}, accept)).toEqual({ ok: true, value: { a: 1 } })
  })

  it('sends nothing when storage is unreadable', async () => {
    const { transport, calls } = setup([], {
      read: async () => { throw new Error('blocked') }, compareAndSet: async () => false,
    })
    expect(await transport.write('/a', {}, accept)).toMatchObject({ ok: false, error: { code: 'storage-unavailable' } })
    expect(calls).toHaveLength(0)
  })
})

describe('bad replies', () => {
  it('keeps the body of a conflict', async () => {
    const body = { code: 'conflict', message: 'x', data: { cart: { items: [] } } }
    const { transport } = setup([() => reply(body, undefined, 409)])
    expect(await transport.write('/a', {}, accept)).toMatchObject({ ok: false, error: { kind: 'conflict' }, body })
  })

  it('separates broken JSON from an HTML error page', async () => {
    const { transport } = setup([() => new Response('<html>'), () => new Response('<html>', { status: 500 })])
    expect(await transport.read('/cart', accept)).toMatchObject({ ok: false, error: { kind: 'protocol', code: 'invalid-json' } })
    expect(await transport.read('/cart', accept)).toMatchObject({ ok: false, error: { kind: 'transport', code: 'http-500' } })
  })

  it('keeps the queue usable after a parser throws', async () => {
    const { transport } = setup([() => reply({}), () => reply({ a: 1 })])
    await expect(transport.read('/cart', () => { throw new Error('bug') })).rejects.toThrow('bug')
    expect(await transport.read('/cart', accept)).toEqual({ ok: true, value: { a: 1 } })
  })
})

describe('expired token', () => {
  const locked = { ...session, attempt: { id: 'a', revision: 'c0', gateway: 'bacs' } }

  it.each([
    ['read', () => reply({ items: [] }, foreign)],
    ['write', () => reply({ code: 'woocommerce_rest_missing_nonce' }, foreign, 401)],
  ] satisfies ['read' | 'write', Handler][])('does not switch to another cart on a %s', async (kind, handler) => {
    const storage = createMemoryStorage(locked)
    const { transport } = setup([handler], storage)
    const result = kind === 'read' ? await transport.read('/cart', accept) : await transport.write('/a', {}, accept)
    expect(result).toMatchObject({ ok: false, error: { kind: 'session', code: 'cart-token-expired' } })
    if (kind === 'write') expect(result).toMatchObject({ delivery: 'rejected' })
    expect(await storage.read()).toEqual(locked)
  })
})

describe('delivery', () => {
  it('knows that a write was not sent', async () => {
    const { transport, calls } = setup([networkError, networkError], createMemoryStorage())
    expect(await transport.write('/a', {}, accept)).toMatchObject({ ok: false, delivery: 'not-sent' })
    expect(calls.map((call) => call.method)).toEqual(['GET', 'GET'])
  })

  it.each([[400, 'rejected'], [409, 'rejected'], [408, 'unknown'], [500, 'unknown']])(
    'maps status %i to %s', async (status, delivery) => {
      const { transport } = setup([() => reply({}, undefined, status)])
      expect(await transport.write('/a', {}, accept)).toMatchObject({ ok: false, delivery })
    },
  )

  it('keeps the reply when the session was replaced during a write', async () => {
    const storage = createMemoryStorage(session)
    const { transport } = setup([async () => {
      await storage.compareAndSet(session, null)
      return reply({ order_id: 5 }, t1)
    }], storage)
    expect(await transport.write('/checkout', {}, accept)).toMatchObject({
      ok: false, error: { code: 'session-replaced' }, delivery: 'unknown', body: { order_id: 5 },
    })
  })

  it('is unknown after a network error', async () => {
    const { transport } = setup([networkError])
    expect(await transport.write('/a', {}, accept)).toMatchObject({ ok: false, delivery: 'unknown' })
  })

  it('is unknown when a successful reply cannot be read', async () => {
    const { transport } = setup([() => new Response('<html>')])
    expect(await transport.write('/a', {}, accept)).toMatchObject({ ok: false, error: { code: 'invalid-json' }, delivery: 'unknown' })
  })
})

it('rejects paths that leave the Store API', async () => {
  const { transport, calls } = setup([], createMemoryStorage())
  await expect(transport.read('/../../wp/v2/users', accept)).rejects.toThrow(TypeError)
  await expect(transport.write('/../../wp/v2/users', {}, accept)).rejects.toThrow(TypeError)
  expect(calls).toHaveLength(0)
})

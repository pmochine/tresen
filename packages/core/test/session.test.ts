import { afterEach, expect, it, vi } from 'vitest'
import { createMemoryStorage, createSessionStore, type SessionStorage } from '../src/session.ts'
import { cartToken } from './tokens.ts'

const [old, renewed, second] = [cartToken('t_1', 0), cartToken('t_1', 1), cartToken('t_1', 2)]

afterEach(() => { vi.useRealTimers() })

const ids = () => {
  let next = 0
  return () => `id-${++next}`
}

it('keeps the first session when two tabs create one', async () => {
  const storage = createMemoryStorage()
  const [a, b] = await Promise.all([
    createSessionStore(storage, ids()).create(old),
    createSessionStore(storage, ids()).create(cartToken('t_2')),
  ])
  expect(a).toMatchObject({ ok: true, value: { created: true, session: { token: old } } })
  expect(b).toMatchObject({ ok: true, value: { created: false, session: { token: old } } })
})

it('renews the token and leaves the cart revision and the attempt alone', async () => {
  const attempt = { id: 'a', revision: 'c', gateway: 'bacs' }
  const session = { id: 's', token: old, revision: 'r', cartRevision: 'c', attempt }
  const storage = createMemoryStorage(session)
  await createSessionStore(storage, ids()).renewToken(session, renewed)
  expect(await storage.read()).toEqual({ ...session, token: renewed, revision: 'id-1' })
})

it('keeps a token that another tab renewed first', async () => {
  const session = { id: 's', token: old, revision: 'r', cartRevision: 'c' }
  const storage = createMemoryStorage(session)
  const store = createSessionStore(storage, ids())
  await store.renewToken(session, renewed)
  expect(await store.renewToken(session, second)).toMatchObject({ ok: true, value: { token: renewed } })
})

it('does not overwrite a write that lands between read and write', async () => {
  const session = { id: 's', token: old, revision: 'r', cartRevision: 'c' }
  const memory = createMemoryStorage(session)
  let interfere = true
  const storage: SessionStorage = {
    read: memory.read,
    compareAndSet: async (previous, next) => {
      if (interfere) {
        interfere = false
        await memory.compareAndSet(session, { ...session, revision: 'r2', cartRevision: 'c2' })
      }
      return memory.compareAndSet(previous, next)
    },
  }
  await createSessionStore(storage, ids()).renewToken(session, renewed)
  expect(await memory.read()).toMatchObject({ token: renewed, cartRevision: 'c2' })
})

it('reports a replaced session and blocked storage', async () => {
  const session = { id: 's', token: old, revision: 'r', cartRevision: 'c' }
  expect(await createSessionStore(createMemoryStorage(), ids()).renewToken(session, renewed))
    .toMatchObject({ ok: false, error: { kind: 'session', code: 'session-replaced' } })
  const blocked: SessionStorage = {
    read: async () => { throw new Error('blocked') },
    compareAndSet: async () => { throw new Error('blocked') },
  }
  expect(await createSessionStore(blocked, ids()).create(old))
    .toMatchObject({ ok: false, error: { kind: 'session', code: 'storage-unavailable' } })
})

it('never stores a token that opens another cart', async () => {
  const session = { id: 's', token: old, revision: 'r', cartRevision: 'c' }
  const storage = createMemoryStorage(session)
  const store = createSessionStore(storage, ids())
  expect(await store.renewToken(session, cartToken('t_2')))
    .toMatchObject({ ok: false, error: { kind: 'session', code: 'cart-token-expired' } })
  expect(await store.renewToken(session, 'garbage')).toMatchObject({ ok: false, error: { code: 'invalid-cart-token' } })
  expect(await storage.read()).toEqual(session)
})

it('gives up when other tabs keep writing', async () => {
  const session = { id: 's', token: old, revision: 'r', cartRevision: 'c' }
  const storage: SessionStorage = { read: async () => session, compareAndSet: async () => false }
  expect(await createSessionStore(storage, ids()).renewToken(session, renewed))
    .toMatchObject({ ok: false, error: { code: 'storage-contended' } })
})

it('does not wait forever for storage', async () => {
  vi.useFakeTimers()
  const hanging: SessionStorage = {
    read: () => new Promise(() => undefined), compareAndSet: () => new Promise(() => undefined),
  }
  const store = createSessionStore(hanging, ids())
  const results = Promise.all([store.read(), store.create(old)])
  await vi.advanceTimersByTimeAsync(3_000)
  for (const result of await results) {
    expect(result).toMatchObject({ ok: false, error: { code: 'storage-unavailable' } })
  }
})

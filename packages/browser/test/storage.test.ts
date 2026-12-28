import type { Session } from '@tresen/core'
import { createClient } from '@tresen/core'
import { describe, expect, it, vi } from 'vitest'
import { createBrowserStorage, fingerprint, parseSession, SESSION_KEY } from '../src/storage.ts'

const session = (revision: string, extra: Partial<Session> = {}): Session =>
  ({ id: 's', token: 't', revision, cartRevision: 'c', ...extra })

/** One browser: the tabs share the storage and the locks. */
function browser() {
  const entries = new Map<string, string>()
  const area = {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => { entries.set(key, value) },
    removeItem: (key: string) => { entries.delete(key) },
  }
  let last: Promise<unknown> = Promise.resolve()
  const locks = { request: (_name: string, task: () => unknown) => (last = last.then(task)) } as unknown as LockManager
  return { area, locks, entries }
}

describe('browser storage', () => {
  it('lets only one of two tabs write', async () => {
    const { area, locks } = browser()
    const [one, two] = [createBrowserStorage(area, locks, vi.fn()), createBrowserStorage(area, locks, vi.fn())]
    await one.compareAndSet(null, session('1'))
    const results = await Promise.all([one.compareAndSet(session('1'), session('2')), two.compareAndSet(session('1'), session('3'))])
    expect(results).toEqual([true, false])
    expect((await two.read())?.revision).toBe('2')
  })

  it('refuses every write without locks', async () => {
    const storage = createBrowserStorage(browser().area, undefined, vi.fn())
    await expect(storage.compareAndSet(null, session('1'))).rejects.toThrow('Web Locks')
  })

  it('does not treat a damaged session as an empty one', async () => {
    const { area, locks, entries } = browser()
    const storage = createBrowserStorage(area, locks, vi.fn())
    const fetch = vi.fn<typeof globalThis.fetch>()
    const { cart, checkout } = createClient({
      storeApi: new URL('https://example.test/store'), verificationApi: new URL('https://example.test/tresen'),
      fetch, session: storage, randomId: () => 'id',
    })
    for (const text of [
      '{', 'null', '{"id":"s"}', JSON.stringify({ ...session('1'), attempt: {} }),
      JSON.stringify({ ...session('1'), attempt: null }), JSON.stringify({ ...session('1'), cartContents: [] }),
      JSON.stringify({ ...session('1'), attempt: { id: 'a', revision: 'c', gateway: '', ref: {} } }),
    ]) {
      entries.set(SESSION_KEY, text)
      await expect(storage.read()).rejects.toThrow()
      await expect(storage.compareAndSet(null, session('1'))).rejects.toThrow()
      for (const result of [await cart.get(), await cart.add(7, 1), await checkout.recover(), await checkout.cancel()]) {
        expect(result).toMatchObject({ ok: false, error: { kind: 'session', code: 'session-damaged' } })
      }
      expect(entries.get(SESSION_KEY)).toBe(text)
    }
    expect(fetch).not.toHaveBeenCalled()
  })

  it('distinguishes blocked storage from damaged data', async () => {
    const { area, locks } = browser()
    const fetch = vi.fn<typeof globalThis.fetch>()
    const { cart } = createClient({
      storeApi: new URL('https://example.test/store'), verificationApi: new URL('https://example.test/tresen'),
      fetch, randomId: () => 'id',
      session: createBrowserStorage({ ...area, getItem: () => { throw new Error('blocked') } }, locks, vi.fn()),
    })
    expect(await cart.get()).toMatchObject({ ok: false, error: { code: 'storage-unavailable' } })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('reports the order of an attempt only if the session is current', async () => {
    const { area, locks } = browser()
    const onOrder = vi.fn()
    const storage = createBrowserStorage(area, locks, onOrder)
    const next = session('1', { attempt: { id: 'a', revision: 'c', gateway: 'bacs', ref: { id: 7, key: 'k' } } })
    expect(await storage.compareAndSet(session('0'), next)).toBe(false)
    expect(onOrder).not.toHaveBeenCalled()
    await storage.compareAndSet(null, next)
    expect(onOrder).toHaveBeenCalledWith({ id: 7, key: 'k' })
  })

  it('reports the order to this tab also if the storage is full, but not for an outdated session', async () => {
    const { area, locks, entries } = browser()
    const onOrder = vi.fn()
    const storage = createBrowserStorage({ ...area, setItem: (key, value) => {
      if (value.includes('"ref"')) throw new DOMException('full', 'QuotaExceededError')
      area.setItem(key, value)
    } }, locks, onOrder)
    const attempt = { id: 'a', revision: 'c', gateway: 'bacs' }
    await storage.compareAndSet(null, session('1', { attempt }))
    const next = session('2', { attempt: { ...attempt, ref: { id: 7, key: 'k' } } })
    expect(await storage.compareAndSet(session('0'), next)).toBe(false)
    expect(onOrder).not.toHaveBeenCalled()
    await expect(storage.compareAndSet(session('1', { attempt }), next)).rejects.toThrow('full')
    expect(onOrder).toHaveBeenCalledExactlyOnceWith({ id: 7, key: 'k' })
    expect(parseSession(entries.get(SESSION_KEY)!)).toEqual(session('1', { attempt }))
  })

  it('ignores a renewed token, so two tabs do not refresh each other forever', () => {
    const text = (value: Session) => JSON.stringify(value)
    expect(fingerprint(text(session('2', { token: 'new' })))).toBe(fingerprint(text(session('1'))))
    expect(fingerprint(text(session('1', { cartRevision: 'd' })))).not.toBe(fingerprint(text(session('1'))))
    expect(fingerprint(null)).not.toBe(fingerprint(text(session('1'))))
    expect(parseSession(null)).toBeNull()
  })
})

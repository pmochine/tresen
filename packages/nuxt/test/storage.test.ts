import type { Session } from '@tresen/core'
import { describe, expect, it, vi } from 'vitest'
import { createBrowserStorage, fingerprint, parseSession, SESSION_KEY } from '../src/runtime/storage.ts'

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
    for (const text of ['{', 'null', '{"id":"s"}']) {
      entries.set(SESSION_KEY, text)
      await expect(storage.read()).rejects.toThrow()
      await expect(storage.compareAndSet(null, session('1'))).rejects.toThrow()
    }
  })

  it('reports the order of an attempt only after it is stored', async () => {
    const { area, locks } = browser()
    const onOrder = vi.fn()
    const storage = createBrowserStorage(area, locks, onOrder)
    const next = session('1', { attempt: { id: 'a', revision: 'c', gateway: 'bacs', ref: { id: 7, key: 'k' } } })
    expect(await storage.compareAndSet(session('0'), next)).toBe(false)
    expect(onOrder).not.toHaveBeenCalled()
    await storage.compareAndSet(null, next)
    expect(onOrder).toHaveBeenCalledWith({ id: 7, key: 'k' })
  })

  it('ignores a renewed token, so two tabs do not refresh each other forever', () => {
    const text = (value: Session) => JSON.stringify(value)
    expect(fingerprint(text(session('2', { token: 'new' })))).toBe(fingerprint(text(session('1'))))
    expect(fingerprint(text(session('1', { cartRevision: 'd' })))).not.toBe(fingerprint(text(session('1'))))
    expect(fingerprint(null)).not.toBe(fingerprint(text(session('1'))))
    expect(parseSession(null)).toBeNull()
  })
})

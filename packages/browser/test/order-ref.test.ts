import { describe, expect, it } from 'vitest'
import { createOrderMemory, takeReturn } from '../src/order-ref.ts'

describe('return from WordPress', () => {
  it('takes the reference and keeps the rest of the fragment', () => {
    expect(takeReturn('#tresen_order=7&tresen_key=wc_order_x')).toEqual({ ref: { id: 7, key: 'wc_order_x' }, rest: '' })
    expect(takeReturn('#a=1&tresen_order=7&tresen_key=k')).toEqual({ ref: { id: 7, key: 'k' }, rest: '#a=1' })
  })

  it('ignores a fragment without a usable reference', () => {
    for (const hash of ['', '#top', '#tresen_order=7', '#tresen_order=x&tresen_key=k', '#tresen_order=-1&tresen_key=k', '#tresen_order=1.5&tresen_key=k']) {
      expect(takeReturn(hash)).toBeNull()
    }
  })

  it('remembers the order for a reload, also if the storage is blocked', () => {
    const entries = new Map<string, string>()
    const area = { getItem: (key: string) => entries.get(key) ?? null, setItem: (key: string, value: string) => { entries.set(key, value) }, removeItem: (key: string) => { entries.delete(key) } }
    createOrderMemory(() => area).remember({ id: 7, key: 'k' })
    expect(createOrderMemory(() => area).read()).toEqual({ id: 7, key: 'k' })

    // A reload must not bring back an earlier order if the new one does not fit.
    const full = { ...area, setItem: () => { throw new Error('full') } }
    const memory = createOrderMemory(() => full)
    memory.remember({ id: 9, key: 'k' })
    expect(memory.read()).toEqual({ id: 9, key: 'k' })
    expect(createOrderMemory(() => full).read()).toBeNull()

    const blocked = createOrderMemory(() => { throw new Error('blocked') })
    expect(blocked.read()).toBeNull()
    blocked.remember({ id: 8, key: 'k' })
    expect(blocked.read()).toEqual({ id: 8, key: 'k' })
  })
})

import type { OrderRef } from '@tresen/core'

const ORDER_KEY = 'tresen:order'

export interface OrderMemory {
  read(): OrderRef | null
  remember(ref: OrderRef): void
}

const isRef = (value: Partial<OrderRef> | null): value is OrderRef =>
  Number.isSafeInteger(value?.id) && Number(value?.id) > 0 && typeof value?.key === 'string' && value.key !== ''

/** Remembers the last order of this tab, so the confirmation page survives a reload. */
export function createOrderMemory(area: () => Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>): OrderMemory {
  let current: OrderRef | null = null
  return {
    read() {
      if (current) return current
      try {
        const value = JSON.parse(area().getItem(ORDER_KEY) ?? 'null') as Partial<OrderRef> | null
        return isRef(value) ? { id: value.id, key: value.key } : null
      } catch {
        return null
      }
    },
    remember(ref) {
      current = { id: ref.id, key: ref.key }
      try {
        const tab = area()
        // If the new order does not fit, a reload must not show an earlier one.
        tab.removeItem(ORDER_KEY)
        tab.setItem(ORDER_KEY, JSON.stringify(current))
      } catch {
        // The storage can be full or blocked. Then the order is known until the next reload.
      }
    },
  }
}

/** Splits the order reference that WordPress adds from the rest of the fragment. */
export function takeReturn(hash: string): { ref: OrderRef; rest: string } | null {
  const params = new URLSearchParams(hash.replace(/^#/, ''))
  const ref = { id: Number(params.get('tresen_order')), key: params.get('tresen_key') ?? '' }
  if (!isRef(ref)) return null
  params.delete('tresen_order')
  params.delete('tresen_key')
  const rest = params.toString()
  return { ref, rest: rest === '' ? '' : `#${rest}` }
}

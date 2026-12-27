import type { Shop } from '@tresen/browser'
import { computed, shallowRef } from 'vue'

/** Turns the state of the shop into refs. */
export function createState(shop: Shop) {
  const all = shallowRef(shop.get())
  shop.subscribe((next) => { all.value = next })
  return {
    shop,
    cart: {
      cart: computed(() => all.value.cart.cart),
      error: computed(() => all.value.cart.error),
      pending: computed(() => all.value.cart.pending),
      ...shop.cart,
    },
    checkout: {
      state: computed(() => all.value.checkout.state),
      open: computed(() => all.value.checkout.open),
      outcome: computed(() => all.value.checkout.outcome),
      error: computed(() => all.value.checkout.error),
      ...shop.checkout,
    },
    order: {
      outcome: computed(() => all.value.order.outcome),
      error: computed(() => all.value.order.error),
      ...shop.order,
    },
  }
}

export type TresenState = ReturnType<typeof createState>

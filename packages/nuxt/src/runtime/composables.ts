import { useNuxtApp } from 'nuxt/app'
import type { TresenState } from './state.ts'

const useState = () => useNuxtApp().$tresen as TresenState

/** The shop behind the composables, for use inside this module. */
export const useTresenShop = (): TresenState['shop'] => useState().shop

/** The cart of this visitor. It is null on the server and until the first item is in it. */
export const useTresenCart = (): TresenState['cart'] => useState().cart

/**
 * Places orders. `open` is true while a payment is not finished, also if it belongs to another tab
 * or if the page was reloaded. Then offer `recover()` and `cancel()`. Do not call `recover()`
 * because another tab changed `open`, because this can stop the order that the other tab just sends.
 */
export const useTresenCheckout = (): TresenState['checkout'] => useState().checkout

/** The last order of this tab, for the confirmation page. Call `load()` in onMounted(). */
export const useTresenOrder = (): TresenState['order'] => useState().order

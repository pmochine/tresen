import { createCard, INITIAL_CARD, type Card, type CardOptions } from '@tresen/browser'
import type { PaymentAdapter } from '@tresen/core'
import { useRuntimeConfig } from 'nuxt/app'
import { computed, onBeforeUnmount, onMounted, shallowRef, watch, type Ref } from 'vue'

/**
 * Shows the card field of Stripe in `container`. If Stripe loads too slowly, the status is `failed`
 * first, and it still becomes `ready` when Stripe arrives.
 */
export function useTresenCard(container: Readonly<Ref<HTMLElement | null>>, options: CardOptions = {}) {
  const { stripeKey } = useRuntimeConfig().public.tresen as { stripeKey: string }
  const state = shallowRef(INITIAL_CARD)
  let card: Card | null = null

  onMounted(() => {
    card = createCard(stripeKey, options)
    card.subscribe((next) => { state.value = next })
    card.mount(container.value)
  })
  watch(container, (element) => card?.mount(element), { flush: 'post' })
  onBeforeUnmount(() => {
    card?.destroy()
    card = null
  })

  return {
    status: computed(() => state.value.status),
    message: computed(() => state.value.message),
    complete: computed(() => state.value.complete),
    /** The payment for `submit()`. Returns null while the card field is not ready. */
    payment: (): PaymentAdapter | null => card?.payment() ?? null,
  }
}

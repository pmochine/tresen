import type { Stripe, StripeCardElement, StripeCardElementOptions } from '@stripe/stripe-js'
import type { PaymentAdapter } from '@tresen/core'
import { stripeCard } from '@tresen/core/stripe'
import { useRuntimeConfig } from 'nuxt/app'
import { onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'

const PATIENCE_MS = 15_000

/** One instance per page, because every instance adds hidden frames. */
let loading: Promise<Stripe | null> | null = null

function openStripe(key: string): Promise<Stripe | null> {
  // This import adds the script of Stripe only when somebody calls it.
  loading ??= import('@stripe/stripe-js/pure').then(({ loadStripe }) => loadStripe(key)).catch((error: unknown) => {
    loading = null
    throw error
  })
  return loading
}

export type CardStatus = 'loading' | 'ready' | 'failed'

/**
 * Shows the card field of Stripe in `container`. If Stripe loads too slowly, the status is `failed`
 * first, and it still becomes `ready` when Stripe arrives.
 */
export function useTresenCard(container: Readonly<Ref<HTMLElement | null>>, options: StripeCardElementOptions = {}) {
  const { stripeKey } = useRuntimeConfig().public.tresen as { stripeKey: string }
  const status = ref<CardStatus>('loading')
  const message = ref('')
  let stripe: Stripe | null = null
  let card: StripeCardElement | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  let gone = false

  function mount(element: HTMLElement | null): void {
    if (!card) return
    if (element) card.mount(element)
    else card.unmount()
  }

  async function load(): Promise<void> {
    timer = setTimeout(() => { status.value = 'failed' }, PATIENCE_MS)
    try {
      stripe = await openStripe(stripeKey)
      if (gone || !stripe) return
      card = stripe.elements().create('card', options)
      card.on('ready', () => {
        clearTimeout(timer)
        status.value = 'ready'
      })
      card.on('change', (event) => { message.value = event.error?.message ?? '' })
      mount(container.value)
    } catch (error) {
      clearTimeout(timer)
      status.value = 'failed'
      console.error(error)
    }
  }

  onMounted(load)
  watch(container, mount, { flush: 'post' })
  onBeforeUnmount(() => {
    gone = true
    clearTimeout(timer)
    card?.destroy()
    card = null
  })

  /** The payment for `submit()`. Returns null while the card field is not ready. */
  function payment(): PaymentAdapter | null {
    if (!stripe || !card || status.value !== 'ready') return null
    const [sdk, field] = [stripe, card]
    return stripeCard({
      stripe: sdk,
      createPaymentMethod: ({ billing }) => sdk.createPaymentMethod({
        type: 'card',
        card: field,
        billing_details: {
          name: `${billing.firstName} ${billing.lastName}`,
          email: billing.email,
          address: { line1: billing.address1, city: billing.city, postal_code: billing.postcode, country: billing.country },
        },
      }),
    })
  }

  return { status, message, payment }
}

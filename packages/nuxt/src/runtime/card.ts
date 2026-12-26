import type { Stripe, StripeCardElement, StripeCardElementOptions, StripeElementLocale } from '@stripe/stripe-js'
import type { PaymentAdapter } from '@tresen/core'
import { stripeCard } from '@tresen/core/stripe'
import { useRuntimeConfig } from 'nuxt/app'
import { onBeforeUnmount, onMounted, readonly, ref, watch, type Ref } from 'vue'
import { openStripe, PATIENCE_MS } from './stripe.ts'

export type CardStatus = 'loading' | 'ready' | 'failed'

export interface CardOptions {
  locale?: StripeElementLocale
  element?: StripeCardElementOptions
}

/**
 * Shows the card field of Stripe in `container`. If Stripe loads too slowly, the status is `failed`
 * first, and it still becomes `ready` when Stripe arrives.
 */
export function useTresenCard(container: Readonly<Ref<HTMLElement | null>>, { locale, element }: CardOptions = {}) {
  const { stripeKey } = useRuntimeConfig().public.tresen as { stripeKey: string }
  const status = ref<CardStatus>('loading')
  const message = ref('')
  const complete = ref(false)
  let stripe: Stripe | null = null
  let card: StripeCardElement | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  let gone = false
  let mounted = false

  function mount(target: HTMLElement | null): void {
    if (!card) return
    complete.value = false
    mounted = target !== null
    if (target) card.mount(target)
    else card.unmount()
  }

  async function load(): Promise<void> {
    timer = setTimeout(() => { status.value = 'failed' }, PATIENCE_MS)
    try {
      stripe = await openStripe(stripeKey)
      if (gone || !stripe) return
      card = stripe.elements(locale === undefined ? undefined : { locale }).create('card', { ...element, disableLink: true })
      card.on('ready', () => {
        clearTimeout(timer)
        status.value = 'ready'
      })
      card.on('change', (event) => {
        message.value = event.error?.message ?? ''
        complete.value = mounted && event.complete && !event.empty
      })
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
    mounted = false
    complete.value = false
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

  return { status, message, complete: readonly(complete), payment }
}

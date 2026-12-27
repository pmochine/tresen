import type { Stripe, StripeCardElement, StripeCardElementOptions, StripeElementLocale } from '@stripe/stripe-js'
import type { PaymentAdapter } from '@tresen/core'
import { stripeCard } from '@tresen/core/stripe'
import { createObservable, type Observable } from './observable.ts'
import { openStripe, PATIENCE_MS } from './stripe.ts'

export type CardStatus = 'loading' | 'ready' | 'failed'

export interface CardState {
  readonly status: CardStatus
  /** The current error of the card field, or an empty text. */
  readonly message: string
  readonly complete: boolean
}

export interface CardOptions {
  locale?: StripeElementLocale
  element?: StripeCardElementOptions
}

export interface Card extends Observable<CardState> {
  /** Shows the field in `element`. Pass null before you remove the element from the page. */
  mount(element: HTMLElement | null): void
  /** The payment for `submit()`. Returns null while the card field is not ready. */
  payment(): PaymentAdapter | null
  destroy(): void
}

export const INITIAL_CARD: CardState = { status: 'loading', message: '', complete: false }

/**
 * Loads the card field of Stripe. If Stripe loads too slowly, the status is `failed` first, and it
 * still becomes `ready` when Stripe arrives.
 */
export function createCard(stripeKey: string, { locale, element }: CardOptions = {}): Card {
  const store = createObservable<CardState>(INITIAL_CARD)
  const change = (next: Partial<CardState>) => store.set({ ...store.get(), ...next })
  let stripe: Stripe | null = null
  let card: StripeCardElement | null = null
  let target: HTMLElement | null = null
  let gone = false
  const timer = setTimeout(() => change({ status: 'failed' }), PATIENCE_MS)

  async function load(): Promise<void> {
    try {
      stripe = await openStripe(stripeKey)
      if (gone || !stripe) return
      card = stripe.elements(locale === undefined ? undefined : { locale }).create('card', { ...element, disableLink: true })
      card.on('ready', () => {
        clearTimeout(timer)
        change({ status: 'ready' })
      })
      card.on('change', (event) => change({
        message: event.error?.message ?? '',
        complete: target !== null && event.complete && !event.empty,
      }))
      if (target) card.mount(target)
    } catch (error) {
      clearTimeout(timer)
      if (!gone) change({ status: 'failed' })
      console.error(error)
    }
  }
  void load()

  return {
    get: store.get,
    subscribe: store.subscribe,
    mount(next) {
      if (gone || next === target) return
      target = next
      change({ complete: false })
      if (next) card?.mount(next)
      else card?.unmount()
    },
    payment() {
      if (!stripe || !card || store.get().status !== 'ready') return null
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
    },
    destroy() {
      if (gone) return
      gone = true
      clearTimeout(timer)
      change({ complete: false })
      card?.destroy()
      card = null
    },
  }
}

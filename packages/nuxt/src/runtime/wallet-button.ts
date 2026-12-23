import type { Stripe, StripeElements, StripeExpressCheckoutElementOptions } from '@stripe/stripe-js'
import type { Cart, CheckoutInput, Money, Outcome, Result } from '@tresen/core'
import { stripeCard } from '@tresen/core/stripe'

/** The payment and the cart that the customer approved in the wallet. Give both to `submit()`. */
export type WalletApproval = Pick<CheckoutInput, 'payment' | 'reviewed'>

export type WalletStatus = 'loading' | 'ready' | 'unavailable' | 'failed'

export interface WalletButton {
  mount(element: HTMLElement): void
  /** Call it after every change of the cart. */
  update(): void
  destroy(): void
}

export interface WalletButtonOptions {
  stripe: Stripe
  /** Returns null while the customer cannot order, for example because the cart is locked. */
  cart(): Cart | null
  approve(approval: WalletApproval): Promise<Result<Outcome>>
  report(status: WalletStatus): void
  element?: StripeExpressCheckoutElementOptions
}

/** Stripe counts these currencies in whole units: https://docs.stripe.com/currencies#zero-decimal */
const WHOLE = new Set(['BIF', 'CLP', 'DJF', 'GNF', 'JPY', 'KMF', 'KRW', 'MGA', 'PYG', 'RWF', 'VND', 'VUV', 'XAF', 'XOF', 'XPF'])
/** Stripe has more rules for these amounts: three decimals, or hundredths that must be zero. */
const REFUSED = new Set(['BHD', 'JOD', 'KWD', 'OMR', 'TND', 'ISK', 'UGX'])

/**
 * WooCommerce and Stripe can count a currency in different units. Then the wallet would show a
 * wrong amount, so this returns null and the shop offers no wallet.
 */
export function walletAmount({ amount, currency, minorUnit }: Money): { amount: number; currency: string } | null {
  if (amount <= 0 || REFUSED.has(currency) || minorUnit !== (WHOLE.has(currency) ? 0 : 2)) return null
  return { amount, currency: currency.toLowerCase() }
}

/** Shows the buttons of Apple Pay and Google Pay. The browser decides which of them exist. */
export function createWalletButton({ stripe, cart, approve, report, element = {} }: WalletButtonOptions): WalletButton | null {
  const total = cart()?.total
  const start = total ? walletAmount(total) : null
  if (!start) return null
  const elements: StripeElements = stripe.elements({
    ...start, mode: 'payment', paymentMethodCreation: 'manual', allowedPaymentMethodTypes: ['card'],
  })
  const button = elements.create('expressCheckout', {
    ...element,
    // Other buttons of Stripe need their own payment method in WooCommerce.
    paymentMethods: { ...element.paymentMethods, link: 'never', paypal: 'never', klarna: 'never', amazonPay: 'never' },
  })
  let reviewed: WalletApproval['reviewed'] | null = null

  button.on('ready', ({ availablePaymentMethods }) => {
    report(availablePaymentMethods?.applePay || availablePaymentMethods?.googlePay ? 'ready' : 'unavailable')
  })
  button.on('loaderror', () => report('failed'))
  button.on('click', (event) => {
    const current = cart()
    if (!current || !walletAmount(current.total)) return event.reject()
    // The wallet shows this amount. If the cart changes while the wallet is open, the checkout refuses the order.
    reviewed = { revision: current.revision, total: { ...current.total } }
    event.resolve()
  })
  button.on('cancel', () => { reviewed = null })
  button.on('confirm', async (event) => {
    const approved = reviewed
    reviewed = null
    const wallet = event.expressPaymentType
    if (!approved || (wallet !== 'apple_pay' && wallet !== 'google_pay')) return event.paymentFailed({ reason: 'fail' })
    let payment: WalletApproval['payment']
    try {
      const { error: invalid } = await elements.submit()
      const created = invalid ? { error: invalid } : await stripe.createPaymentMethod({ elements })
      if (created.error) return event.paymentFailed({ reason: 'invalid_payment_data' })
      payment = stripeCard({ stripe, wallet, createPaymentMethod: async () => created })
    } catch (error) {
      console.error(error)
      return event.paymentFailed({ reason: 'fail' })
    }
    try {
      const result = await approve({ reviewed: approved, payment })
      if (!result.ok || result.value.state === 'failed' || result.value.state === 'cancelled') event.paymentFailed({ reason: 'fail' })
    } catch (error) {
      // The payment can be complete, so the wallet must not report a failure.
      console.error(error)
    }
  })

  return {
    mount: (target) => button.mount(target),
    update() {
      const latest = cart()?.total
      const next = latest ? walletAmount(latest) : null
      if (next) void elements.update(next)
    },
    destroy: () => button.destroy(),
  }
}

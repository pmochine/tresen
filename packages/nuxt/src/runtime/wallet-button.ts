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
  const initial = cart()
  if (!initial) return null
  const start = walletAmount(initial.total)
  if (!start) return null
  const elements: StripeElements = stripe.elements({
    ...start, mode: 'payment', paymentMethodCreation: 'manual', allowedPaymentMethodTypes: ['card'],
  })
  const button = elements.create('expressCheckout', {
    ...element,
    // Other buttons of Stripe need their own payment method in WooCommerce.
    paymentMethods: { ...element.paymentMethods, link: 'never', paypal: 'never', klarna: 'never', amazonPay: 'never' },
  })
  const snapshot = ({ revision, total }: Cart) => ({ revision, total: { ...total } })
  let displayed = snapshot(initial)
  let reviewed: WalletApproval['reviewed'] | null = null
  let updating = false
  let changed = false
  let failed = false

  function disable() {
    failed = true
    reviewed = null
    report('failed')
  }

  // Stripe must finish one update before it receives the next one.
  async function update() {
    if (failed) return
    if (updating) {
      changed = true
      return
    }
    updating = true
    try {
      do {
        changed = false
        const current = cart()
        if (!current) return
        const next = snapshot(current)
        const amount = walletAmount(next.total)
        if (!amount) return
        const { error } = await elements.update(amount)
        if (error) return disable()
        displayed = next
      } while (changed && !failed)
    } catch {
      disable()
    } finally {
      updating = false
    }
  }

  button.on('ready', ({ availablePaymentMethods }) => {
    if (!failed) report(availablePaymentMethods?.applePay || availablePaymentMethods?.googlePay ? 'ready' : 'unavailable')
  })
  button.on('loaderror', disable)
  button.on('click', (event) => {
    const current = cart()
    reviewed = null
    if (failed || updating || !current || current.revision !== displayed.revision
      || current.total.amount !== displayed.total.amount || current.total.currency !== displayed.total.currency
      || current.total.minorUnit !== displayed.total.minorUnit) return event.reject()
    reviewed = displayed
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
    update,
    destroy() {
      failed = true
      button.destroy()
    },
  }
}

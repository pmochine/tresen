import type { PaymentAdapter } from '../checkout/checkout.ts'
import type { Cart, Customer } from '../cart.ts'
import { fail, ok } from '../errors.ts'

export interface StripeError {
  type?: string | undefined
  code?: string | undefined
  message?: string | undefined
}

interface IntentResult {
  paymentIntent?: { status: string } | undefined
  error?: StripeError | undefined
}

/** The part of Stripe.js that this adapter uses. The object that `loadStripe()` returns fits. */
export interface StripeActions {
  handleNextAction(options: { clientSecret: string }): Promise<IntentResult>
  confirmCardPayment(clientSecret: string): Promise<IntentResult>
}

export interface StripeCardOptions {
  stripe: StripeActions
  /** Set this if the card comes from a wallet. The gateway then offers Stripe only the type "card". */
  wallet?: 'apple_pay' | 'google_pay'
  /** Creates the payment method from your card form, for example with `stripe.createPaymentMethod()`. */
  createPaymentMethod(customer: Customer, cart: Cart): Promise<{ paymentMethod?: { id: string } | undefined; error?: StripeError | undefined }>
}

const PAYMENT_METHOD = /^pm_\w+$/
/** The gateway puts the secret for 3D Secure into the fragment of a link: prefix, order, secret, nonce. */
const CONFIRMATION = /^#wc-stripe-confirm-pi:(\d+):(pi_[A-Za-z0-9]+_secret_[A-Za-z0-9]+):/
const COMPLETED = new Set(['succeeded', 'processing', 'requires_capture'])

/** Runs 3D Secure. Only a clear answer of Stripe counts, everything else rejects. */
async function authenticate(stripe: StripeActions, clientSecret: string): Promise<'completed' | 'declined'> {
  let result = await stripe.handleNextAction({ clientSecret })
  if (result.paymentIntent?.status === 'requires_action') result = await stripe.confirmCardPayment(clientSecret)
  const { paymentIntent, error } = result
  if (paymentIntent && COMPLETED.has(paymentIntent.status)) return 'completed'
  if (
    paymentIntent?.status === 'requires_payment_method' || paymentIntent?.status === 'canceled'
    || error?.type === 'card_error' || error?.code === 'payment_intent_authentication_failure'
  ) return 'declined'
  throw new Error(`unclear 3D Secure result: ${error?.code ?? error?.type ?? paymentIntent?.status ?? 'empty'}`)
}

/** Card payments with the plugin "WooCommerce Stripe Payment Gateway". */
export function stripeCard({ stripe, wallet, createPaymentMethod }: StripeCardOptions): PaymentAdapter {
  return {
    gateway: 'stripe',

    async prepare(customer, cart) {
      const { paymentMethod, error } = await createPaymentMethod(customer, cart)
      if (error) {
        const kind = error.type === 'validation_error' || error.type === 'card_error' ? 'validation' : 'gateway'
        return fail(kind, error.code ?? 'card-rejected', error.message ? { serverMessage: error.message } : {})
      }
      if (!paymentMethod || !PAYMENT_METHOD.test(paymentMethod.id)) return fail('gateway', 'invalid-payment-method')
      return ok({ data: [
        // The gateway reads its own name from here to find the payment type "card".
        { key: 'payment_method', value: 'stripe' },
        { key: 'wc-stripe-payment-method', value: paymentMethod.id },
        { key: 'wc-stripe-is-deferred-intent', value: true },
        ...(wallet ? [{ key: 'express_payment_type', value: wallet }] : []),
      ] })
    },

    interpret({ details }, orderId) {
      const [, order, clientSecret] = CONFIRMATION.exec(details.redirect ?? '') ?? []
      return clientSecret && Number(order) === orderId
        ? { kind: 'challenge', run: () => authenticate(stripe, clientSecret) }
        : { kind: 'verify' }
    },
  }
}

import type { Stripe } from '@stripe/stripe-js'

/** How long a payment field can load before the shop offers something else. */
export const PATIENCE_MS = 15_000

/** One instance per page, because every instance adds hidden frames. */
let loading: Promise<Stripe | null> | null = null

export function openStripe(key: string): Promise<Stripe | null> {
  // This import adds the script of Stripe only when somebody calls it.
  loading ??= import('@stripe/stripe-js/pure').then(({ loadStripe }) => loadStripe(key)).catch((error: unknown) => {
    loading = null
    throw error
  })
  return loading
}

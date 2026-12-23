import type { StripeExpressCheckoutElementOptions } from '@stripe/stripe-js'
import type { Outcome, Result } from '@tresen/core'
import { useRuntimeConfig } from 'nuxt/app'
import { onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'
import { useTresenCart, useTresenCheckout } from './composables.ts'
import { openStripe, PATIENCE_MS } from './stripe.ts'
import { createWalletButton, type WalletApproval, type WalletButton, type WalletStatus } from './wallet-button.ts'

/**
 * Shows the buttons of Apple Pay and Google Pay in `container`. Mount it after the customer entered the
 * address and the shipping method, because the wallet approves the total of the cart. `approve` gets the
 * payment and the approved cart, and it must return the result of `submit()`.
 */
export function useTresenWallet(
  container: Readonly<Ref<HTMLElement | null>>,
  approve: (approval: WalletApproval) => Promise<Result<Outcome>>,
  element: StripeExpressCheckoutElementOptions = {},
) {
  const { stripeKey } = useRuntimeConfig().public.tresen as { stripeKey: string }
  const { cart, pending } = useTresenCart()
  const { open } = useTresenCheckout()
  const status = ref<WalletStatus>('loading')
  let stripe: Awaited<ReturnType<typeof openStripe>> = null
  let button: WalletButton | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  let gone = false

  const current = () => (open.value || pending.value ? null : cart.value)

  function startTimer(): void {
    clearTimeout(timer)
    timer = setTimeout(() => { status.value = 'failed' }, PATIENCE_MS)
  }

  function report(next: WalletStatus): void {
    clearTimeout(timer)
    status.value = next
  }

  // While the cart is locked, this waits for the next change.
  function show(): void {
    if (button || gone || !stripe || !container.value || !current()) return
    startTimer()
    try {
      button = createWalletButton({
        stripe, approve, report, element,
        cart: current,
      })
      if (button) button.mount(container.value)
      else report('unavailable')
    } catch (error) {
      report('failed')
      console.error(error)
    }
  }

  onMounted(async () => {
    startTimer()
    try {
      stripe = await openStripe(stripeKey)
      if (stripe && !current()) clearTimeout(timer)
      show()
    } catch (error) {
      report('failed')
      console.error(error)
    }
  })
  watch([cart, pending, open], () => { button ? button.update() : show() })
  onBeforeUnmount(() => {
    gone = true
    clearTimeout(timer)
    button?.destroy()
    button = null
  })

  return { status }
}

import type { Outcome, Result } from '@tresen/core'
import { useRuntimeConfig } from 'nuxt/app'
import { onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'
import { useTresenCart, useTresenCheckout } from './composables.ts'
import { openStripe, PATIENCE_MS } from './stripe.ts'
import { createWalletButton, type WalletApproval, type WalletButton, type WalletButtonOptions, type WalletStatus } from './wallet-button.ts'

export interface WalletOptions extends Pick<WalletButtonOptions, 'locale' | 'element'> {
  express?: true | { countries?: string[] }
}

/**
 * Shows Apple Pay and Google Pay in `container`. Express mode collects the address and shipping
 * method in the wallet. `approve` must return the result of `submit()`.
 */
export function useTresenWallet(
  container: Readonly<Ref<HTMLElement | null>>,
  approve: (approval: WalletApproval) => Promise<Result<Outcome>>,
  options: WalletOptions = {},
) {
  const { stripeKey } = useRuntimeConfig().public.tresen as { stripeKey: string }
  const { cart, pending, customer, destination, shipping } = useTresenCart()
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
        stripe, approve, report,
        ...(options.element && { element: options.element }),
        ...(options.locale && { locale: options.locale }),
        ...(options.express && { express: {
          ...(options.express === true ? {} : options.express),
          customer,
          destination,
          choose: shipping,
        } }),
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

import { createWallet, INITIAL_WALLET, type Wallet, type WalletApproval, type WalletOptions } from '@tresen/browser'
import type { Outcome, Result } from '@tresen/core'
import { useRuntimeConfig } from 'nuxt/app'
import { computed, onBeforeUnmount, onMounted, shallowRef, watch, type Ref } from 'vue'
import { useTresenShop } from './composables.ts'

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
  const shop = useTresenShop()
  const state = shallowRef(INITIAL_WALLET)
  let wallet: Wallet | null = null

  function close(): void {
    wallet?.destroy()
    wallet = null
    state.value = INITIAL_WALLET
  }

  function open(element: HTMLElement | null): void {
    close()
    if (!element) return
    wallet = createWallet(shop, stripeKey, element, approve, options)
    wallet.subscribe((next) => { state.value = next })
  }

  onMounted(() => {
    open(container.value)
    watch(container, open, { flush: 'post' })
  })
  onBeforeUnmount(close)

  return { status: computed(() => state.value.status) }
}

'use client'

import {
  createCard, createWallet, INITIAL_CARD, INITIAL_WALLET, type Card, type CardOptions, type CardState, type WalletApproval,
  type WalletOptions, type WalletState,
} from '@tresen/browser'
import type { Outcome, PaymentAdapter, Result } from '@tresen/core'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useConnection, usePart } from './provider.ts'

/** The cart of this visitor. It is null on the server and until the first item is in it. */
export function useTresenCart() {
  const { shop } = useConnection()
  const state = usePart(shop, 'cart')
  return useMemo(() => ({ ...state, ...shop.cart }), [state, shop])
}

/**
 * Places orders. `open` is true while a payment is not finished, also if it belongs to another tab
 * or if the page was reloaded. Then offer `recover()` and `cancel()`. Do not call `recover()`
 * because another tab changed `open`, because this can stop the order that the other tab just sends.
 */
export function useTresenCheckout() {
  const { shop } = useConnection()
  const state = usePart(shop, 'checkout')
  return useMemo(() => ({ ...state, ...shop.checkout }), [state, shop])
}

/** The last order of this tab, for the confirmation page. Call `load()` in an effect. */
export function useTresenOrder() {
  const { shop } = useConnection()
  const state = usePart(shop, 'order')
  return useMemo(() => ({ ...state, ...shop.order }), [state, shop])
}

/** Always returns the value of the last finished render, also in a callback that Stripe keeps for longer. */
function useLatest<T>(value: T) {
  const latest = useRef(value)
  useEffect(() => { latest.current = value })
  return latest
}

/**
 * Shows the card field of Stripe in the element that gets `ref`. If Stripe loads too slowly, the
 * status is `failed` first, and it still becomes `ready` when Stripe arrives. The options count
 * from the moment when the field appears.
 */
export function useTresenCard(options: CardOptions = {}) {
  const { stripeKey } = useConnection()
  const [element, ref] = useState<HTMLElement | null>(null)
  const [state, setState] = useState<CardState>(INITIAL_CARD)
  const card = useRef<Card | null>(null)
  const latest = useLatest(options)

  useEffect(() => {
    if (!element) return
    const current = createCard(stripeKey, latest.current)
    const stop = current.subscribe(setState)
    card.current = current
    current.mount(element)
    return () => {
      stop()
      current.destroy()
      card.current = null
      setState(INITIAL_CARD)
    }
  }, [element, stripeKey, latest])

  /** The payment for `submit()`. Returns null while the card field is not ready. */
  const payment = useCallback((): PaymentAdapter | null => card.current?.payment() ?? null, [])
  return { ...state, ref, payment }
}

/**
 * Shows Apple Pay and Google Pay in the element that gets `ref`. Express mode collects the address
 * and shipping method in the wallet. `approve` must return the result of `submit()`. The options
 * count from the moment when the button appears.
 */
export function useTresenWallet(
  approve: (approval: WalletApproval) => Promise<Result<Outcome>>,
  options: WalletOptions = {},
) {
  const { shop, stripeKey } = useConnection()
  const [element, ref] = useState<HTMLElement | null>(null)
  const [state, setState] = useState<WalletState>(INITIAL_WALLET)
  const latest = useLatest({ approve, options })

  useEffect(() => {
    if (!element) return
    const wallet = createWallet(shop, stripeKey, element, (approval) => latest.current.approve(approval), latest.current.options)
    const stop = wallet.subscribe(setState)
    return () => {
      stop()
      wallet.destroy()
      setState(INITIAL_WALLET)
    }
  }, [element, shop, stripeKey, latest])

  return { ...state, ref }
}

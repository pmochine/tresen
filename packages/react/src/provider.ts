'use client'

import { createShop, INITIAL_STATE, type Shop, type ShopState } from '@tresen/browser'
import { createContext, createElement, useContext, useEffect, useMemo, useSyncExternalStore, type ReactNode } from 'react'

interface Connection {
  shop: Shop
  stripeKey: string
}

const Context = createContext<Connection | null>(null)

/**
 * One shop per address for the whole life of the page. React can throw a component away and create it
 * again, and that must not forget an order that is on its way.
 */
const shops = new Map<string, Shop>()

function findShop(backend: string): Shop {
  const known = shops.get(backend)
  if (known) return known
  const shop = createShop({ backend })
  // The server answers many visitors, so it keeps nothing.
  if (typeof document !== 'undefined') shops.set(backend, shop)
  return shop
}

export interface TresenProviderProps {
  /** Full address of your WordPress site, for example https://wp.example */
  backend: string
  /** Publishable key of Stripe. Only `useTresenCard()` and `useTresenWallet()` need it. */
  stripeKey?: string
  children?: ReactNode
}

/** Put it around every page that uses the hooks, for example in the root layout. */
export function TresenProvider({ backend, stripeKey = '', children }: TresenProviderProps) {
  const shop = findShop(backend)
  // Effects run after the hydration, so the first page is the same as on the server.
  useEffect(() => shop.start(), [shop])
  const connection = useMemo(() => ({ shop, stripeKey }), [shop, stripeKey])
  return createElement(Context.Provider, { value: connection }, children)
}

export function useConnection(): Connection {
  const connection = useContext(Context)
  if (!connection) throw new Error('Put <TresenProvider> around the page that uses this hook.')
  return connection
}

/** Reads one part of the state. The component renders again only if this part changes. */
export function usePart<K extends keyof ShopState>(shop: Shop, part: K): ShopState[K] {
  return useSyncExternalStore(shop.subscribe, () => shop.get()[part], () => INITIAL_STATE[part])
}

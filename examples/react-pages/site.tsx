'use client'

import { TresenProvider, useTresenCart, useTresenCheckout } from '@tresen/react'
import { createContext, useContext, useState, type ComponentType, type ReactNode } from 'react'

export interface LinkProps {
  href: string
  className?: string
  children: ReactNode
}

export interface AddressForm {
  email: string
  firstName: string
  lastName: string
  address1: string
  postcode: string
  city: string
}

interface SiteContext {
  Link: ComponentType<LinkProps>
  /** Opens another page of the shop without a reload. */
  go: (path: string) => void
  form: AddressForm
  setForm: (form: AddressForm) => void
  stripeKey: string
}

const Context = createContext<SiteContext | null>(null)

export function useSite(): SiteContext {
  const site = useContext(Context)
  if (!site) throw new Error('Put <Site> around the pages.')
  return site
}

interface SiteProps extends Pick<SiteContext, 'Link' | 'go'> {
  backend: string
  stripeKey?: string
  children: ReactNode
}

/** The frame of the shop. It stays on the page when the customer goes from page to page. */
export function Site({ backend, stripeKey = '', Link, go, children }: SiteProps) {
  // The address stays here when the customer goes back to the products and returns.
  const [form, setForm] = useState<AddressForm>({
    email: '', firstName: 'Test', lastName: 'Customer', address1: 'Street 1', postcode: '10115', city: 'Berlin',
  })
  return (
    <TresenProvider backend={backend} stripeKey={stripeKey}>
      <Context value={{ Link, go, form, setForm, stripeKey }}>
        <Header />
        <main>{children}</main>
      </Context>
    </TresenProvider>
  )
}

function Header() {
  const { Link } = useSite()
  const { cart } = useTresenCart()
  const { open } = useTresenCheckout()
  const count = cart?.items.reduce((sum, item) => sum + item.quantity, 0) ?? 0
  return (
    <header>
      <Link href="/" className="brand">Tresen example shop</Link>
      <span className="badge">Test mode, no real money</span>
      <Link href="/checkout">Checkout ({open ? 'open payment' : count})</Link>
    </header>
  )
}

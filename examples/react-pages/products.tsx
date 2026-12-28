'use client'

import { decodeHtmlEntities } from '@tresen/core'
import { useTresenCart, useTresenCheckout } from '@tresen/react'
import { useRef } from 'react'
import { explain, formatGross, formatMinor, issuesOf } from 'tresen-example-shared/format'
import { useSite } from './site.tsx'

export interface Product {
  id: number
  name: string
  is_in_stock: boolean
  prices: { price: string; currency_code: string; currency_minor_unit: number }
}

export function Products({ products }: { products: Product[] }) {
  const { Link } = useSite()
  const { cart, pending, error, refresh, add, update, remove } = useTresenCart()
  const { open } = useTresenCheckout()
  const cartTitle = useRef<HTMLHeadingElement>(null)
  /** During a change, a button does nothing. A disabled one would lose the focus of the keyboard. */
  const when = (ready: boolean, action: () => unknown) => ({ disabled: open, 'aria-disabled': !ready, onClick: () => { if (ready) void action() } })

  async function removeItem(change: Parameters<typeof remove>[0]) {
    // The button goes away together with the item.
    if ((await remove(change)).ok) cartTitle.current?.focus()
  }

  return (
    <>
      <h1>Products</h1>
      <p>All prices include tax. Shipping is extra.</p>
      {open && <p className="notice">A payment is still open, so the cart is locked. <Link href="/checkout">Go to the checkout</Link></p>}
      <ul>
        {products.map(({ id, name, is_in_stock, prices }) => (
          <li key={id}>
            <strong>{name}</strong>
            <span>{formatMinor(Number(prices.price), prices.currency_code, prices.currency_minor_unit)}</span>
            {is_in_stock ? <button {...when(!pending, () => add(id, 1))}>Add {name}</button> : <span>Sold out</span>}
          </li>
        ))}
      </ul>

      <h2 ref={cartTitle} tabIndex={-1}>Cart</h2>
      {error && <p className="error" role="alert">{explain(error)} {!cart && <button onClick={refresh}>Try again</button>}</p>}
      {issuesOf(cart) && <p className="error" role="alert">{issuesOf(cart)}</p>}
      {/* Without an answer of the shop, nobody knows if the cart is empty. */}
      {!cart?.items.length ? !open && !(error && !cart) && <p>The cart is empty.</p> : (
        <>
          <ul>
            {cart.items.map(({ key, name, quantity, total }) => {
              const title = decodeHtmlEntities(name)
              return (
                <li key={key}>
                  <span>{title}</span>
                  <span className="quantity">
                    <button aria-label={`One ${title} less`} {...when(!pending && quantity > 1, () => update({ key, previous: quantity, quantity: quantity - 1 }))}>−</button>
                    <span data-test="quantity">{quantity}</span>
                    <button aria-label={`One ${title} more`} {...when(!pending, () => update({ key, previous: quantity, quantity: quantity + 1 }))}>+</button>
                  </span>
                  <span>{formatGross(total)}</span>
                  <button {...when(!pending, () => removeItem({ key, previous: quantity }))}>Remove</button>
                </li>
              )
            })}
          </ul>
          <p><Link href="/checkout" className="button">Go to the checkout</Link></p>
        </>
      )}
    </>
  )
}

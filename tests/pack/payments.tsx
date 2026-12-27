'use client'

import type { Customer } from '@tresen/core'
import { payPal } from '@tresen/core/paypal'
import { useTresenCard, useTresenCart, useTresenCheckout, useTresenWallet } from '@tresen/react'

const address = { firstName: 'Ada', lastName: 'Test', address1: 'Street 1', postcode: '10115', city: 'Berlin', country: 'DE' }
const buyer: Customer = { billing: { ...address, email: 'ada@example.com' }, shipping: address }

export default function Payments() {
  const { cart } = useTresenCart()
  const { submit } = useTresenCheckout()
  const card = useTresenCard({ locale: 'en' })
  const wallet = useTresenWallet(({ customer, payment, reviewed }) => submit({ customer: customer ?? buyer, payment, reviewed }), { express: true })

  function pay(payment = card.payment()) {
    if (cart && payment) return submit({ customer: buyer, payment, reviewed: cart })
  }
  return (
    <>
      <div ref={wallet.ref} />
      <div ref={card.ref} />
      <button disabled={!card.complete} onClick={() => pay()}>Card</button>
      <button onClick={() => pay(payPal())}>PayPal</button>
    </>
  )
}

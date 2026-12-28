'use client'

import { useTresenOrder } from '@tresen/react'
import { useEffect, useState } from 'react'
import { reveal } from 'tresen-example-shared/focus'
import { explain, formatMoney, keptNote, TITLES } from 'tresen-example-shared/format'
import { useSite } from './site.tsx'

export function Complete() {
  const { Link } = useSite()
  const { outcome, error, load } = useTresenOrder()
  const [loading, setLoading] = useState(true)

  async function check() {
    setLoading(true)
    await load()
    setLoading(false)
  }
  useEffect(() => { void load().then(() => setLoading(false)) }, [load])

  const unclear = outcome?.state === 'pending' || outcome?.state === 'unknown'
  if (loading) return <p role="status">We look for your order.</p>
  return (
    <>
      {error && <p ref={reveal} className="error" role="alert">{explain(error)}</p>}
      {!error && !outcome && <p>This tab knows no order. If you ordered something, look at your email.</p>}
      {outcome && (
        <>
          <h1 ref={reveal} data-test="result" data-state={outcome.state}>{TITLES[outcome.state]}</h1>
          {keptNote(location.search, outcome.state) && <p className="notice" data-test="kept">{keptNote(location.search, outcome.state)}</p>}
          {'total' in outcome && (
            <dl>
              <dt>Order</dt><dd>{outcome.orderId}</dd>
              <dt>Total</dt><dd>{formatMoney(outcome.total)}</dd>
            </dl>
          )}
          {outcome.state === 'awaiting-transfer' && (
            <p data-test="transfer">
              Please transfer {formatMoney(outcome.total)} and use “Order {outcome.orderId}” as the reference.
              This test shop has no bank account, so do not send money. A real shop shows its IBAN here.
            </p>
          )}
          {unclear && <p><button onClick={check}>Check again</button></p>}
        </>
      )}
      {unclear && <p><Link href="/checkout" className="button">Finish or cancel the payment</Link></p>}
      {!outcome && <p><Link href="/checkout">Go to the checkout</Link></p>}
      <p><Link href="/">Back to the products</Link></p>
    </>
  )
}

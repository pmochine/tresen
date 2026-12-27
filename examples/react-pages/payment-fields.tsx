'use client'

import { useTresenCard, useTresenWallet, type WalletApproval } from '@tresen/react'
import type { Outcome, Result } from '@tresen/core'

const TEST_CARDS = [
  ['4242 4242 4242 4242', 'Payment works'],
  ['4000 0000 0000 3220', 'The bank asks for approval (3D Secure)'],
  ['4000 0000 0000 0002', 'The bank declines the card'],
  ['4000 0000 0000 9995', 'Not enough money'],
  ['4000 0084 0000 1629', 'Declined after the approval'],
]

export function CardField({ card: { ref, status, message } }: { card: ReturnType<typeof useTresenCard> }) {
  return (
    <>
      <div ref={ref} className="card-field" data-test="card" data-status={status} />
      {status === 'loading' && <p>Stripe loads.</p>}
      {status === 'failed' && <p className="error" role="alert">Stripe did not load. Use another payment method, or reload the page.</p>}
      {message && <p className="error" role="alert">{message}</p>}
      <details open>
        <summary>Test cards</summary>
        <p>Use any date in the future and any three digits as the code.</p>
        <table>
          <tbody>{TEST_CARDS.map(([number, result]) => <tr key={number}><td><code>{number}</code></td><td>{result}</td></tr>)}</tbody>
        </table>
      </details>
    </>
  )
}

interface WalletButtonsProps {
  approve: (approval: WalletApproval) => Promise<Result<Outcome>>
  express?: boolean
}

export function WalletButtons({ approve, express = false }: WalletButtonsProps) {
  const { ref, status } = useTresenWallet(approve, {
    // A test shop shows the buttons also if the wallet holds no card yet.
    element: { paymentMethods: { applePay: 'always', googlePay: 'always' } },
    ...(express && { express: { countries: ['DE'] } }),
  })
  return (
    <>
      <div ref={ref} data-test="wallet" data-status={status} />
      {status === 'unavailable' && !express && <p>This browser offers neither Apple Pay nor Google Pay here.</p>}
      {status === 'failed' && <p>The wallets did not load. Use another payment method.</p>}
    </>
  )
}

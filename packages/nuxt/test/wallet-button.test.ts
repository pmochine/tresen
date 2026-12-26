import type { Stripe } from '@stripe/stripe-js'
import type { Cart, Customer, Money, Outcome, Result } from '@tresen/core'
import { describe, expect, it, vi } from 'vitest'
import { createWalletButton, walletAmount, type WalletApproval } from '../src/runtime/wallet-button.ts'

const money = (amount: number, currency = 'EUR', minorUnit = 2) => ({ amount, currency, minorUnit }) as Money
const cartOf = (amount: number, revision = 'r1') => ({ revision, total: money(amount) }) as Cart
const paid: Result<Outcome> = { ok: true, value: { state: 'paid', orderId: 7, total: money(1785), extra: {} } }

function setup(outcome: Result<Outcome> = paid, created: object = { paymentMethod: { id: 'pm_1' } }) {
  const page: { cart: Cart | null } = { cart: cartOf(1785) }
  const handlers = new Map<string, (event: unknown) => unknown>()
  const button = { on: (name: string, handler: (event: unknown) => unknown) => { handlers.set(name, handler) }, mount: vi.fn(), destroy: vi.fn() }
  const elements = { create: vi.fn(() => button), update: vi.fn(async (): Promise<{ error?: object }> => ({})), submit: vi.fn(async () => ({})) }
  const stripe = { elements: vi.fn(() => elements), createPaymentMethod: vi.fn(async () => created) }
  const approve = vi.fn(async (_approval: WalletApproval) => outcome)
  const report = vi.fn()
  const wallet = createWalletButton({ stripe: stripe as unknown as Stripe, cart: () => page.cart, approve, report })
  const fire = async (name: string, event: object = {}) => { await handlers.get(name)?.(event) }
  const click = async () => {
    const event = { resolve: vi.fn(), reject: vi.fn() }
    await fire('click', event)
    return event
  }
  const confirm = async (expressPaymentType = 'google_pay') => {
    const event = { expressPaymentType, paymentFailed: vi.fn() }
    await fire('confirm', event)
    return event
  }
  return { page, wallet, elements, stripe, approve, report, fire, click, confirm }
}

describe('wallet button', () => {
  it('submits the cart that the customer approved, not a newer one', async () => {
    const { page, approve, click, confirm } = setup()
    expect((await click()).resolve).toHaveBeenCalled()
    page.cart = cartOf(9999, 'r2')
    expect((await confirm()).paymentFailed).not.toHaveBeenCalled()
    const approval = approve.mock.calls[0]![0]
    expect(approval.reviewed).toEqual({ revision: 'r1', total: money(1785) })
    expect(await approval.payment.prepare({} as Customer, {} as Cart)).toMatchObject({ ok: true, value: { data: expect.arrayContaining([
      { key: 'wc-stripe-payment-method', value: 'pm_1' }, { key: 'express_payment_type', value: 'google_pay' },
    ]) } })
  })

  it('does not open while the customer cannot order', async () => {
    const { page, click } = setup()
    page.cart = null
    const event = await click()
    expect(event.reject).toHaveBeenCalled()
    expect(event.resolve).not.toHaveBeenCalled()
  })

  it('uses every approval once', async () => {
    const { approve, click, confirm, fire } = setup()
    await click()
    await confirm()
    expect((await confirm()).paymentFailed).toHaveBeenCalled()
    await click()
    await fire('cancel')
    expect((await confirm()).paymentFailed).toHaveBeenCalled()
    expect(approve).toHaveBeenCalledTimes(1)
  })

  it.each<[string, Result<Outcome>]>([
    ['a refused order', { ok: false, error: { kind: 'conflict', code: 'cart-changed' } }],
    ['a failed payment', { ok: true, value: { state: 'failed', orderId: 7, total: money(1), extra: {} } }],
    ['a cancelled order', { ok: true, value: { state: 'cancelled', orderId: 7, total: money(1), extra: {} } }],
  ])('tells the wallet about %s', async (_name, outcome) => {
    const { click, confirm } = setup(outcome)
    await click()
    expect((await confirm()).paymentFailed).toHaveBeenCalled()
  })

  it('reports no failure if the shop breaks after the payment', async () => {
    const { approve, click, confirm } = setup()
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    approve.mockRejectedValueOnce(new Error('navigation'))
    await click()
    expect((await confirm()).paymentFailed).not.toHaveBeenCalled()
    expect(log).toHaveBeenCalled()
    log.mockRestore()
  })

  it('sends no order without a payment method or for another button of Stripe', async () => {
    const broken = setup(paid, { error: { type: 'card_error' } })
    await broken.click()
    expect((await broken.confirm()).paymentFailed).toHaveBeenCalled()
    expect(broken.approve).not.toHaveBeenCalled()
    const other = setup()
    await other.click()
    expect((await other.confirm('link')).paymentFailed).toHaveBeenCalled()
    expect(other.approve).not.toHaveBeenCalled()
  })

  it('reports if the browser offers a wallet', async () => {
    const { report, fire } = setup()
    await fire('ready', { availablePaymentMethods: { applePay: false, googlePay: false, link: true } })
    expect(report).toHaveBeenLastCalledWith('unavailable')
    await fire('ready', { availablePaymentMethods: { applePay: false, googlePay: true } })
    expect(report).toHaveBeenLastCalledWith('ready')
  })

  it.each(['apple_pay', 'google_pay'])('blocks %s until Stripe accepts the latest cart', async (type) => {
    const { page, wallet, elements, click, confirm, approve } = setup()
    let finishFirst!: (result: {}) => void
    let finishLast!: (result: {}) => void
    const first = new Promise<{}>((resolve) => { finishFirst = resolve })
    const last = new Promise<{}>((resolve) => { finishLast = resolve })
    elements.update.mockReturnValueOnce(first).mockReturnValueOnce(last)
    page.cart = cartOf(2000)
    expect((await click()).reject).toHaveBeenCalled()
    wallet?.update()
    expect((await click()).reject).toHaveBeenCalled()
    await confirm(type)
    expect(approve).not.toHaveBeenCalled()
    page.cart = cartOf(1785, 'r2')
    wallet?.update()
    expect(elements.update).toHaveBeenCalledTimes(1)
    finishFirst({})
    await first
    expect((await click()).reject).toHaveBeenCalled()
    expect(elements.update).toHaveBeenCalledTimes(2)
    expect(elements.update).toHaveBeenLastCalledWith({ amount: 1785, currency: 'eur' })
    finishLast({})
    await last
    expect((await click()).resolve).toHaveBeenCalled()
    await confirm(type)
    expect(approve.mock.calls[0]?.[0].reviewed).toEqual(page.cart)
  })

  it.each(['error', 'rejection'])('disables the wallet after an update %s', async (failure) => {
    const { wallet, elements, click, confirm, approve, report } = setup()
    if (failure === 'error') elements.update.mockResolvedValueOnce({ error: {} })
    else elements.update.mockRejectedValueOnce(new Error('offline'))
    wallet?.update()
    await Promise.resolve()
    expect((await click()).reject).toHaveBeenCalled()
    await confirm()
    expect(approve).not.toHaveBeenCalled()
    expect(report).toHaveBeenCalledWith('failed')
  })

  it('follows the total of the cart', () => {
    const { page, wallet, elements } = setup()
    page.cart = cartOf(2000)
    wallet?.update()
    expect(elements.update).toHaveBeenCalledWith({ amount: 2000, currency: 'eur' })
  })

  it('refuses amounts that Stripe can read in another unit', () => {
    expect(walletAmount(money(1785))).toEqual({ amount: 1785, currency: 'eur' })
    expect(walletAmount(money(500, 'JPY', 0))).toEqual({ amount: 500, currency: 'jpy' })
    expect(walletAmount(money(500000, 'HUF', 2))).toEqual({ amount: 500000, currency: 'huf' })
    expect(walletAmount(money(500, 'MGA', 0))).toEqual({ amount: 500, currency: 'mga' })
    for (const total of [money(0), money(5000, 'HUF', 0), money(500, 'MGA', 2), money(500, 'COP', 0), money(18, 'EUR', 0), money(50000, 'JPY', 2), money(500, 'ISK', 0), money(1000, 'KWD', 3)]) {
      expect(walletAmount(total)).toBeNull()
    }
  })
})

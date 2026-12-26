import type {
  ChangeResolveDetails, ExpressCheckoutAddress, ShippingRate, Stripe, StripeElementLocale,
  StripeExpressCheckoutElementOptions,
} from '@stripe/stripe-js'
import type { Address, Cart, CheckoutInput, Customer, Destination, Money, Outcome, Result } from '@tresen/core'
import { stripeCard } from '@tresen/core/stripe'

/** The payment, reviewed cart and, in express mode, the wallet's customer details. */
export type WalletApproval = Pick<CheckoutInput, 'payment' | 'reviewed'> & { customer: Customer | null }

export type WalletStatus = 'loading' | 'ready' | 'unavailable' | 'failed'

export interface WalletButton {
  mount(element: HTMLElement): void
  /** Call it after every change of the cart. */
  update(): void
  destroy(): void
}

export interface WalletButtonOptions {
  stripe: Stripe
  /** Returns null while the customer cannot order, for example because the cart is locked. */
  cart(): Cart | null
  approve(approval: WalletApproval): Promise<Result<Outcome>>
  report(status: WalletStatus): void
  locale?: StripeElementLocale
  element?: StripeExpressCheckoutElementOptions
  express?: {
    countries?: string[]
    destination(input: Destination): Promise<Result<Cart>>
    choose(packageId: number | string, rateId: string): Promise<Result<Cart>>
  }
}

/** Stripe counts these currencies in whole units: https://docs.stripe.com/currencies#zero-decimal */
const WHOLE = new Set(['BIF', 'CLP', 'DJF', 'GNF', 'JPY', 'KMF', 'KRW', 'MGA', 'PYG', 'RWF', 'VND', 'VUV', 'XAF', 'XOF', 'XPF'])
/** Stripe has more rules for these amounts: three decimals, or hundredths that must be zero. */
const REFUSED = new Set(['BHD', 'JOD', 'KWD', 'OMR', 'TND', 'ISK', 'UGX'])

/**
 * WooCommerce and Stripe can count a currency in different units. Then the wallet would show a
 * wrong amount, so this returns null and the shop offers no wallet.
 */
export function walletAmount({ amount, currency, minorUnit }: Money): { amount: number; currency: string } | null {
  if (amount <= 0 || REFUSED.has(currency) || minorUnit !== (WHOLE.has(currency) ? 0 : 2)) return null
  return { amount, currency: currency.toLowerCase() }
}

function shippingRates(cart: Cart): ShippingRate[] | null {
  if (!cart.needsShipping || cart.packages.length !== 1 || !cart.rates.length) return null
  const rates: ShippingRate[] = []
  for (const rate of cart.rates) {
    const amount = rate.cost.net.amount + rate.cost.tax.amount
    if (!Number.isSafeInteger(amount) || amount < 0) return null
    const entry = { id: rate.id, displayName: rate.name, amount }
    if (rate.selected) rates.unshift(entry)
    else rates.push(entry)
  }
  return rates
}

function addressFromWallet(name: string | undefined, address: ExpressCheckoutAddress | undefined): Address | null {
  const address1 = address?.line1?.trim()
  const city = address?.city?.trim()
  const postcode = address?.postal_code?.trim()
  const country = address?.country?.trim()
  if (!address1 || !city || !postcode || !country) return null
  const names = (name ?? '').trim().split(/\s+/)
  const lastName = names.length > 1 ? names.pop()! : ''
  return {
    firstName: names.join(' '), lastName, address1, city, postcode, country,
    ...(address?.line2 && { address2: address.line2 }),
    ...(address?.state && { state: address.state }),
  }
}

interface ShippingChange {
  resolve(details?: ChangeResolveDetails): void
  reject(): void
}

/** Shows the buttons of Apple Pay and Google Pay. The browser decides which of them exist. */
export function createWalletButton({ stripe, cart, approve, report, locale, element = {}, express }: WalletButtonOptions): WalletButton | null {
  const initial = cart()
  if (!initial) return null
  const start = walletAmount(initial.total)
  if (!start) return null
  const elements = stripe.elements({
    ...start, mode: 'payment', paymentMethodCreation: 'manual', allowedPaymentMethodTypes: ['card'],
    ...(locale && { locale }),
  })
  const button = elements.create('expressCheckout', {
    ...element,
    ...(express && {
      emailRequired: true, billingAddressRequired: true, shippingAddressRequired: true,
      ...(express.countries && { allowedShippingCountries: express.countries }),
    }),
    // Other buttons of Stripe need their own payment method in WooCommerce.
    paymentMethods: { ...element.paymentMethods, link: 'never', paypal: 'never', klarna: 'never', amazonPay: 'never' },
  })
  const snapshot = ({ revision, total }: Cart) => ({ revision, total: { ...total } })
  let displayed = snapshot(initial)
  let reviewed: CheckoutInput['reviewed'] | null = null
  let updating: Promise<boolean> | null = null
  let refreshQueued = false
  let refreshAfterSheet = false
  let sheet: { cart: Cart; rejectChange?: () => void } | null = null
  let confirming = false
  let failed = false

  function disable() {
    failed = true
    reviewed = null
    sheet?.rejectChange?.()
    report('failed')
  }

  // Both the page watcher and shipping events go through this queue.
  function updateTotal(nextCart: () => CheckoutInput['reviewed'] | null): Promise<boolean> {
    async function run(): Promise<boolean> {
      if (failed) return false
      const next = nextCart()
      if (!next) return false
      const amount = walletAmount(next.total)
      if (!amount) return false
      try {
        const { error } = await elements.update(amount)
        if (!error && !failed) {
          displayed = next
          return true
        }
      } catch {
        // A rejected update also leaves the total uncertain.
      }
      if (!failed) disable()
      return false
    }
    const task = updating ? updating.then(run) : run()
    updating = task
    void task.then(() => { if (updating === task) updating = null })
    return task
  }

  function update() {
    if (failed || refreshQueued) return
    if (sheet || confirming) {
      refreshAfterSheet = true
      return
    }
    refreshQueued = true
    void updateTotal(() => {
      refreshQueued = false
      const current = cart()
      return current && snapshot(current)
    })
  }

  function closeSheet() {
    sheet?.rejectChange?.()
    sheet = null
    reviewed = null
  }

  function refreshPage() {
    if (!refreshAfterSheet) return
    refreshAfterSheet = false
    update()
  }

  async function changeShipping(event: ShippingChange, change: (cart: Cart) => Promise<Result<Cart>>) {
    const active = sheet
    if (!active || failed) return event.reject()
    active.rejectChange?.()
    reviewed = null

    const current = () => sheet === active && active.rejectChange === reject
    const finish = () => {
      clearTimeout(timer)
      delete active.rejectChange
    }
    const reject = () => {
      finish()
      event.reject()
    }
    const timer = setTimeout(reject, 20_000)
    active.rejectChange = reject
    try {
      const result = await change(active.cart)
      if (!current()) return
      // Shipping changes do not change the revision. A different one belongs to a different cart.
      if (!result.ok || result.value.revision !== active.cart.revision) return reject()
      const rates = shippingRates(result.value)
      if (!rates) return reject()
      const next = snapshot(result.value)
      const accepted = await updateTotal(() => current() ? next : null)
      if (!current()) return
      if (!accepted) return reject()
      event.resolve({ shippingRates: rates })
      if (!current()) return
      active.cart = result.value
      reviewed = next
      finish()
    } catch {
      if (current()) reject()
    }
  }

  button.on('ready', ({ availablePaymentMethods }) => {
    if (!failed) report(availablePaymentMethods?.applePay || availablePaymentMethods?.googlePay ? 'ready' : 'unavailable')
  })
  button.on('loaderror', disable)
  button.on('click', (event) => {
    const current = cart()
    if (sheet || confirming) return event.reject()
    reviewed = null
    if (failed || updating || !current || current.revision !== displayed.revision
      || current.total.amount !== displayed.total.amount || current.total.currency !== displayed.total.currency
      || current.total.minorUnit !== displayed.total.minorUnit) return event.reject()
    if (express) {
      const rates = shippingRates(current)
      if (!rates) return event.reject()
      sheet = { cart: current }
      try {
        event.resolve({ shippingRates: rates })
        reviewed = displayed
      } catch {
        closeSheet()
        event.reject()
      }
    } else {
      reviewed = displayed
      event.resolve()
    }
  })
  if (express) {
    button.on('shippingaddresschange', (event) => {
      const { country, state, postal_code: postcode, city } = event.address
      return changeShipping(event, () => express.destination({ country, state, postcode, city }))
    })
    button.on('shippingratechange', (event) => changeShipping(event, (current) =>
      express.choose(current.packages[0]!, event.shippingRate.id)))
  }
  button.on('cancel', () => {
    closeSheet()
    if (!confirming) refreshPage()
  })
  button.on('confirm', async (event) => {
    const approved = reviewed
    closeSheet()
    const wallet = event.expressPaymentType
    if (confirming) return event.paymentFailed({ reason: 'fail' })
    confirming = Boolean(express)
    try {
      if (!approved || (wallet !== 'apple_pay' && wallet !== 'google_pay')) return event.paymentFailed({ reason: 'fail' })
      let customer: Customer | null = null
      if (express) {
        const { billingDetails, shippingAddress } = event
        const billing = addressFromWallet(billingDetails?.name, billingDetails?.address)
        const email = billingDetails?.email?.trim()
        if (!billing || !email) return event.paymentFailed({ reason: 'invalid_billing_address' })
        const shipping = addressFromWallet(shippingAddress?.name, shippingAddress?.address)
        if (!shipping) return event.paymentFailed({ reason: 'invalid_shipping_address' })
        customer = { billing: { ...billing, email, ...(billingDetails?.phone && { phone: billingDetails.phone }) }, shipping }
      }
      let payment: WalletApproval['payment']
      try {
        const { error: invalid } = await elements.submit()
        const created = invalid ? { error: invalid } : await stripe.createPaymentMethod({ elements })
        if (created.error) return event.paymentFailed({ reason: 'invalid_payment_data' })
        payment = stripeCard({ stripe, wallet, createPaymentMethod: async () => created })
      } catch (error) {
        console.error(error)
        return event.paymentFailed({ reason: 'fail' })
      }
      if (express && failed) return event.paymentFailed({ reason: 'fail' })
      try {
        const result = await approve({ reviewed: approved, payment, customer })
        if (!result.ok || result.value.state === 'failed' || result.value.state === 'cancelled') event.paymentFailed({ reason: 'fail' })
      } catch (error) {
        // The payment can be complete, so the wallet must not report a failure.
        console.error(error)
      }
    } finally {
      confirming = false
      refreshPage()
    }
  })

  return {
    mount: (target) => button.mount(target),
    update,
    destroy() {
      failed = true
      closeSheet()
      button.destroy()
    },
  }
}

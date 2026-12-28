import { decodeHtmlEntities, type Amount, type Cart, type Money, type Outcome, type TresenError } from '@tresen/core'

/** Gives the exact decimal text to the formatter, so no floating point number is involved. */
export const formatMinor = (amount: number, currency: string, minorUnit: number): string =>
  new Intl.NumberFormat('en-IE', { style: 'currency', currency, minimumFractionDigits: minorUnit, maximumFractionDigits: minorUnit }).format(`${amount}E-${minorUnit}` as `${number}`)

export const formatMoney = ({ amount, currency, minorUnit }: Money): string => formatMinor(amount, currency, minorUnit)

export const formatGross = ({ net, tax }: Amount): string =>
  formatMoney({ ...net, amount: (net.amount + tax.amount) as Money['amount'] })

const NO_ANSWER = 'The shop did not answer. Look at your cart, and then try again.'
const CART_GONE = 'Your old cart expired or belongs to another order now. Please look at the cart again.'

const TEXTS: Record<string, string> = {
  network: NO_ANSWER,
  timeout: NO_ANSWER,
  'cart-has-issues': 'Your order was not sent, because the shop found a problem in the cart.',
  'cart-empty': 'Your cart was empty, so nothing was ordered.',
  'cart-token-expired': CART_GONE,
  'session-replaced': CART_GONE,
  'quantity-changed': 'The cart changed in the meantime. Please look at it and try again.',
  'item-missing': 'This item is no longer in the cart.',
  'cart-changed': 'Your cart changed in the meantime. Please look at it again and confirm once more.',
  'total-changed': 'The total changed. Please look at it again and confirm once more.',
  'plugin-too-old': 'The shop needs a newer checkout plugin. Your order was not sent.',
  'plugin-too-new': 'The shop needs a newer checkout app. Your order was not sent.',
  // These texts must also be true after the other tab finished.
  'attempt-open': 'This cart was already being ordered, maybe in another tab. Look there for the result before you order again.',
  tresen_attempt_closed: 'Your order was stopped, because the checkout was opened again, maybe in another tab. Nothing was ordered. You can safely try again.',
  'gateway-unavailable': 'This payment method is not available.',
  'shipping-not-selected': 'Please choose a shipping method.',
  'order-not-placed': 'Your order did not reach the shop. You can safely try again.',
  'payment-not-started': 'The payment did not start. You can safely try again.',
  'storage-unavailable': 'Your browser blocks the storage that the checkout needs.',
  'session-damaged': 'Your saved checkout is damaged. Check whether a payment went through before you start again.',
}

/** WooCommerce names the wrong field, for example the postcode, only in the message of each address. */
const FIELD_ERRORS = new Set(['rest_invalid_param', 'woocommerce_rest_invalid_address'])

/** The field that the server refused. The server names it only in its text, so this works for a shop in English. */
export function refusedField(error: TresenError | null): 'postcode' | 'email' | '' {
  if (!error || !FIELD_ERRORS.has(error.code)) return ''
  const text = explain(error)
  return /postcode/i.test(text) ? 'postcode' : /email/i.test(text) ? 'email' : ''
}

export function explain(error: TresenError): string {
  const text = TEXTS[error.code]
  if (text !== undefined) return text
  if (error.fields && FIELD_ERRORS.has(error.code)) return decodeHtmlEntities([...new Set(Object.values(error.fields))].join(' '))
  return error.serverMessage === undefined ? 'Something went wrong. Look at your cart, and then try again.' : decodeHtmlEntities(error.serverMessage)
}

/** The problems that block the checkout, for example a sold out item. The texts of the shop name the item. */
export const issuesOf = (cart: Cart | null): string =>
  cart?.issues.map(({ serverMessage }) => decodeHtmlEntities(serverMessage)).join(' ') ?? ''

/** Explains a cancellation that came too late. The checkout page adds "?kept" to the address of the confirmation. */
export const keptNote = (address: string, state: Outcome['state']): string =>
  address.includes('?kept') && ['paid', 'awaiting-transfer', 'on-hold'].includes(state)
    ? 'It was too late to cancel. Your order was already placed and stays valid. If you do not want it, contact the shop.' : ''

export const TITLES: Record<Outcome['state'], string> = {
  paid: 'Thank you, your payment arrived.',
  'awaiting-transfer': 'Thank you, we wait for your bank transfer.',
  'on-hold': 'Thank you, we check your payment.',
  pending: 'Your payment is not finished.',
  redirect: 'Your payment is not finished.',
  unknown: 'We do not know the result of your payment yet.',
  failed: 'Your payment failed.',
  cancelled: 'Your order was cancelled.',
  refunded: 'We refunded your order.',
  'check-email': 'We cannot find your order. Look at your email before you order again.',
}

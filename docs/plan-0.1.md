# Tresen 0.1 — Architecture and build plan

## 1. Scope

Tresen is an MIT-licensed headless checkout for WooCommerce. It uses the official Store API. Build from scratch without incorporating GPL code.

Deliver guest checkout for physical products on a reproducible installation. WooCommerce controls the cart, coupons, addresses and shipping rates. Tresen supports bank transfer, Stripe cards with 3D Secure, Apple Pay and Google Pay via Stripe, and PayPal. It checks each order before confirmation.

Defer accounts, subscriptions and saved methods. Exclude catalog management, search, inventory sync, custom shipping rules, offline carts and optimistic writes. Shops own UI, translations, consent, legal copy, withdrawal, analytics, newsletters and operations. React, GraphQL and deployment tooling are out of scope.

## 2. Packages and public API

| Package | Responsibility |
|---|---|
| `@tresen/core` | REST transport, sessions, cart, checkout, payment adapters and verification |
| `@tresen/nuxt` | Reactive bindings, storage, tab synchronization and returns |
| WordPress ZIP | One configurable must-use plugin |

Each client owns its state. Inject browser APIs and gateway SDKs. Core has no Vue, React or Nuxt dependency.

### TypeScript API

```ts
type Minor = number & { readonly __minor: unique symbol }

interface Money {
  amount: Minor
  currency: string
  minorUnit: number
}

interface Session {
  id: string
  token: string
  revision: string
  cartRevision: string
  cartContents?: string
  attempt?: Attempt
}

interface Attempt {
  id: string
  revision: string
  gateway: string
  ref?: OrderRef
}

interface SessionStorage {
  read(): Promise<Session | null>
  compareAndSet(
    previous: Session | null,
    next: Session | null
  ): Promise<boolean>
}

// Storage adapters can throw this for damaged data.
declare class SessionDamagedError extends Error {}

interface OrderRef {
  id: number
  key: string
}

interface Address {
  firstName: string
  lastName: string
  address1: string
  address2?: string
  company?: string
  city: string
  postcode: string
  country: string
  state?: string
  phone?: string
}

interface Customer {
  billing: Address & { email: string }
  shipping: Address
}

interface Destination {
  country: string
  state?: string
  postcode?: string
  city?: string
}

interface Amount {
  net: Money
  tax: Money
}

interface CartItem {
  key: string
  /** The variation ID, if the item is a variation. */
  productId: number
  /** Plain text from the server that can contain HTML entities. */
  name: string
  sku: string
  /** First image's thumbnail or source as plain text. */
  image: string | null
  quantity: number
  /** The line before discounts. */
  subtotal: Amount
  /** The unit price in the cart's currency and precision. */
  price: Money
  /** The line after discounts. */
  total: Amount
}

interface ShippingRate {
  packageId: number | string
  id: string
  name: string
  selected: boolean
  cost: Amount
}

interface Cart {
  /** Changes with items or coupons. A checkout compares it with the reviewed cart. */
  revision: string
  items: readonly CartItem[]
  coupons: readonly string[]
  packages: readonly (number | string)[]
  rates: readonly ShippingRate[]
  needsShipping: boolean
  needsPayment: boolean
  gateways: readonly string[]
  /** Problems that block the checkout, for example an item that is out of stock. */
  issues: readonly { code: string; serverMessage: string }[]
  /** Items before discounts. */
  subtotal: Amount
  discount: Amount
  /** Can be negative. */
  fees: Amount
  /** Null until the server knows a shipping destination. */
  shipping: Amount | null
  tax: Money
  total: Money
}

type Result<T, E = TresenError> =
  | { ok: true; value: T }
  | { ok: false; error: E }

type ErrorKind =
  | 'transport' | 'validation' | 'conflict'
  | 'session' | 'gateway' | 'protocol'
  | 'invalid-reference' | 'busy'

type Delivery = 'not-sent' | 'rejected' | 'unknown'

interface TresenError {
  kind: ErrorKind
  code: string
  serverMessage?: string
  status?: number
  fields?: Readonly<Record<string, string>>
  delivery?: Delivery
  cart?: Cart
}

type CartResult = Promise<Result<Cart>>

interface CartApi {
  get(): CartResult
  add(productId: number, quantity: number): CartResult
  /**
   * `previous` is the quantity that the customer saw. If it is outdated, nothing changes.
   * Two tabs can still pass this comparison at the same moment. Then the last write wins.
   */
  update(change: { key: string; previous: number; quantity: number }): CartResult
  remove(change: { key: string; previous: number }): CartResult
  customer(input: Customer): CartResult
  destination(input: Destination): CartResult
  shipping(packageId: number | string, rateId: string): CartResult
  applyCoupon(code: string): CartResult
  removeCoupon(code: string): CartResult
}

interface PaymentData {
  data: readonly {
    key: string
    value: string | boolean
  }[]
  extensions?: Readonly<Record<string, unknown>>
}

interface PaymentAdapter {
  readonly gateway: string
  prepare(customer: Customer, cart: Cart):
    Promise<Result<PaymentData>>
  /** Reads the answer of the gateway. Without it, the checkout only verifies. */
  interpret?(result: PaymentResult, orderId: number): PaymentAction
}

interface PaymentResult {
  status: string
  details: Readonly<Record<string, string>>
}

type PaymentAction =
  | { kind: 'verify' }
  | { kind: 'redirect'; url: string }
  | { kind: 'challenge'; run(): Promise<'completed' | 'declined'> }

interface CheckoutInput {
  customer: Customer
  payment: PaymentAdapter
  reviewed: Pick<Cart, 'revision' | 'total'>
}

type Outcome =
  | {
      state: 'paid' | 'awaiting-transfer' | 'on-hold' | 'pending'
           | 'failed' | 'cancelled' | 'refunded'
      orderId: number
      total: Money
      /** Fields that the shop adds with its own PHP filter. */
      extra: Readonly<Record<string, unknown>>
      /** Untrusted text that can contain HTML entities. */
      serverMessage?: string
    }
  | { state: 'redirect'; orderId: number; url: string }
  | { state: 'unknown'; orderId?: number }
  | { state: 'check-email' }

interface CheckoutApi {
  submit(input: CheckoutInput): Promise<Result<Outcome>>
  verify(ref: OrderRef): Promise<Result<Outcome>>
  /** Null if no checkout is open. */
  recover(): Promise<Result<Outcome | null>>
  /** Ends an open payment, if the payment provider allows it. */
  cancel(): Promise<Result<Outcome | null>>
  subscribe(listener: (state: CheckoutState) => void): () => void
}

type CheckoutState =
  | 'idle' | 'preparing' | 'submitting' | 'challenging' | 'verifying'
  | Outcome['state'] | 'error'

interface ClientOptions {
  storeApi: URL
  verificationApi: URL
  fetch: typeof fetch
  session: SessionStorage
  randomId: () => string
}

interface Client {
  cart: CartApi
  checkout: CheckoutApi
}

declare function createClient(options: ClientOptions): Client
declare function createMemoryStorage(initial?: Session | null): SessionStorage
declare function decodeHtmlEntities(text: string): string

// @tresen/core/bacs
declare function bankTransfer(): PaymentAdapter

// @tresen/core/paypal
interface PayPalOptions {
  sandbox?: boolean
  recaptcha?(): Promise<{ token: string; version: 'v2' | 'v3' }>
}
declare function payPal(options?: PayPalOptions): PaymentAdapter

// @tresen/core/stripe
interface StripeError {
  type?: string | undefined
  code?: string | undefined
  message?: string | undefined
}

interface IntentResult {
  paymentIntent?: { status: string } | undefined
  error?: StripeError | undefined
}

interface StripeActions {
  handleNextAction(options: { clientSecret: string }): Promise<IntentResult>
  confirmCardPayment(clientSecret: string): Promise<IntentResult>
}

interface StripeCardOptions {
  stripe: StripeActions
  wallet?: 'apple_pay' | 'google_pay'
  createPaymentMethod(customer: Customer, cart: Cart):
    Promise<{ paymentMethod?: { id: string } | undefined; error?: StripeError | undefined }>
}
declare function stripeCard(options: StripeCardOptions): PaymentAdapter
```

The PayPal adapter checks the approval URL. The `sandbox` option selects the test host.

### Transport and cart

- If a token exists, bootstrap with `GET /cart` at startup. Otherwise wait for first cart use. Persist `Cart-Token` and reread it before requests. Guests need neither cookies nor a mandatory nonce.
- Set `cache: 'no-store'` on every request. Bound reads and cart writes separately. Retry transient reads at most once. Never replay writes.
- Validate every response. Reject malformed amounts, unsafe integers and invalid currency precision. Use integer minor units throughout. Preserve zero and three decimal places. Shops format amounts.
- Expose stable codes and field identifiers for localization. WooCommerce can put HTML entities in `serverMessage`. Keep the original text. A shop can use `decodeHtmlEntities()` for common named entities and numeric references. Show the result as text and never render it as HTML.
- Serialize mutations, refreshes and checkout. Coalesce equivalent reads. Keep the queue usable after rejection. Order token updates and cart snapshots independently. When the server renews the token, keep `Session.id`. If the stored `Session.id` changed during a request, discard the response.
- If a token expires, the server answers with a new, empty cart. Compare the `user_id` claim of both tokens. If it differs, store nothing and return `cart-token-expired`. Without an attempt, the cart layer can start a new session with a new ID. With an attempt, never replace the session.
- Classify every failed write as `not-sent`, `rejected` or `unknown`. A `409` from checkout can mean that another checkout runs, so checkout must decide by the error code. After a write timeout, hold the queue until the reply arrives or a second limit ends.
- Before absolute quantity changes or removal, refresh and reject stale quantities. If a `409` contains a valid cart, adopt it.
- Quote shipping with `cart.destination()`. It sends the supplied country, state, postcode and city to both addresses. An open payment attempt blocks it. `submit()` still sends the full customer and checks the revision and total.

Core creates all revisions locally with `randomId()`. The Store API supplies none.

- On creation and every committed session write, assign a fresh UUID to `Session.revision` for compare-and-set.
- When creating a session, generate `Session.cartRevision`. Expose it as `Cart.revision` across reloads. Rotate it before item and coupon mutations, even if delivery later becomes uncertain. Also rotate it when a response shows changed contents. The fingerprint uses item keys and quantities and sorted coupon codes. Reading the same contents keeps the revision steady across tabs.
- When reserving an attempt, copy the reviewed cart revision into `attempt.revision`. Keep it fixed until that attempt ends.

Nuxt supplies `useTresenCart()`, `useTresenCheckout()`, `useTresenOrder()`, `useTresenCard()` and `useTresenWallet()` per application. Keep credentials outside SSR payloads. Share transactional session storage across tabs. When another tab changes the session or the page becomes visible, reread shared state. Ignore a change of the token alone, because every read renews it. Otherwise two tabs refresh each other forever.

Report `session-damaged` if saved data is malformed, including a malformed attempt.
Keep the saved data. A shop can offer an explicit restart after it checks
any open payment. A restart can hide money already taken or a payment that
can still finish. For the browser steps, see [damaged browser storage](../packages/nuxt/README.md#damaged-browser-storage).

## 3. Checkout state machine

**Uncertainty never authorizes another payment.**

The minimum WooCommerce version is **11.3.1**. Before submission, read `GET /wp-json/tresen/v1/version`. It returns `woocommerce`, `plugin` and `protocol`.
Require the integer protocol `1`. A missing, malformed or lower value gives `plugin-too-old`. A higher integer gives `plugin-too-new`.
Stop before the checkout POST if either the protocol or the WooCommerce version fails the check. Never rely on repeat submissions returning an existing order.

| State or event | Required behaviour |
|---|---|
| Cart change during an open attempt | Reject it with `busy`. Send nothing. |
| `idle → preparing` | Guard immediately. Copy the known address fields and the reviewed revision and total before awaiting anything. |
| `preparing` | Validate input, update addresses and refresh. Check shipping and gateway availability. If revision, amount, currency or precision differs, require renewed confirmation. Give the adapter's `prepare()` 120 seconds. On timeout return `payment-preparation-failed`, release the cart queue and ignore a late reply. |
| `submitting` | Atomically reserve the matching revision with a unique attempt ID and gateway. If storage fails or another attempt exists, stop. Send one checkout POST, but only with the token of the session that holds this attempt. |
| The server has no order for the attempt | Release only the matching attempt. Return a structured error and enter `error`. |
| Order reference received | Before verification, challenge or redirect, persist it alongside the shared attempt. If that fails, continue, because the stored attempt ID also leads to the order. |
| `redirect` | Open the approved PayPal URL in the same tab. Keep the cart locked until verification. |
| `challenging` | Execute the validated action once. |
| `verifying` | Poll the status endpoint within a fixed budget. Verify every challenge result. |
| `declined`, or an error with a payable order | Ask the payment provider to cancel. Check the result before releasing the attempt. |
| `completed` with a `pending` order | Ask Stripe for the result and finish the order. |
| Other `pending` | Keep the lock and credentials. Offer `recover()` and `cancel()`. |
| `unknown` | Keep the lock. Offer `recover()`. |
| `check-email` | The shop deleted the order, and the attempt registry confirms it. End the matching attempt. Suggest checking the order email. Make no payment claim. |
| Verified terminal outcome | Return order ID and actual total with currency. After an accepted order, retire the session. After `failed` or `cancelled`, only release the attempt. |

### Totals and lost responses

Send the reviewed amount as a digits-only minor-unit string in `expected_total`. After the client comparison, the server rejects only increases. If `woocommerce_rest_checkout_total_mismatch` occurs, refresh and require confirmation.

The checkout request carries the attempt ID in the field `tresen_attempt`. The server registers it before anything else happens, and the first writer of an ID wins. After an error or a lost response, the client asks `POST /tresen/v1/attempt` what became of the ID:

| Answer | Meaning |
|---|---|
| An order reference | Persist it and verify. |
| `closed` | The request never arrived. The question itself closed the ID, so the server refuses the request if it arrives later. |
| `finished` without an order | WooCommerce rejected the request before the payment. |
| `started` without an order | The request still runs. Ask again, then return `unknown`. |
| `missing` | WooCommerce placed an order, but it is gone. If the answer stays the same for seven seconds, return `check-email`. |

If a request stays silent for two minutes and the shop asks for it, the server closes its ID. If that request continues later, it stops before the payment. Without a question the cart is still locked, so a late request is harmless. If a request with an order stays silent for ten minutes, the server treats it as dead, so `cancel()` can ask Stripe to end its payment. No other elapsed time unlocks a cart. Never automatically retry checkout. On timeout, keep the late response handler. Match updates by attempt ID. Across devices or storage resets, browser coordination cannot guarantee exactly-once execution.

### Recovery and verification

After reload or tab closure, restore the shared attempt. If it contains a reference, `recover()` calls `verify` directly. Otherwise it asks the attempt registry, as after a lost response.

If a bank transfer or a free order exists and all four checks in seven seconds show that its payment never started, `recover()` ends the attempt with `payment-not-started`. The next try reuses that order.

Before analytics starts, consume return credentials and strip sensitive URL parameters. If an explicit reference differs from the stored one, show that order and leave the attempt alone. Invalid credentials stop verification without releasing the attempt.

For an open attempt, require the expected gateway before any claim except `failed`, `cancelled` and `refunded`. If evidence conflicts or the order is still a draft, keep `unknown`. For `processing` and `completed`, require `needs_payment === false` to report `paid`. For a custom status, also require a payment date. Map bank transfer `on-hold` to `awaiting-transfer`. An online order that is `on-hold` is placed, but the shop must first capture or examine the payment. Preserve verified `failed`, `cancelled` and `refunded` separately. Never infer success from storage, redirects or SDK results.

Stripe does not empty the cart after 3D Secure, because its confirmation runs without the cart token. So retire the whole session with the matching attempt. Cleanup failure cannot reverse a verified outcome.

## 4. Payment adapters

Export adapters through optional core subpaths. Bank transfer (`bacs`) goes straight to verification. PayPal accepts only an HTTPS approval URL on its selected host. It checks the path, token, port and credentials. For any other URL, skip navigation and verify the order.

For Stripe cards (`stripe`), inject a narrow Stripe.js interface. Nuxt owns loading, mounting and disposal. After a loading timeout, accept late SDK success. `useTresenCard(container, { locale, element })` passes the locale to Stripe Elements and exposes `complete` while the mounted card field is complete. Use deferred payment methods and one response parser. Run `handleNextAction` for 3D Secure. If the intent still requires action (`requires_action`), call `confirmCardPayment` once. On network errors or ambiguous SDK failures, reject `run()` and verify under lock. Never persist intent secrets.

Apple Pay and Google Pay use the same gateway. `useTresenWallet(container, approve, { locale, element, express })` passes the locale to Stripe Elements. The shop can show the wallet after the address form, or enable express mode before the form so the wallet collects the email and addresses. Express mode can limit the shipping countries and needs exactly one parcel with at least one WooCommerce rate. It lists the selected rate first and includes tax in each rate. Link stays off.

Express address and rate changes update WooCommerce and wait for Stripe to accept the total within 20 seconds. A failed change clears the reviewed cart. A late reply cannot replace a newer review. Page and tab changes leave the wallet's review alone. The approval supplies the revision and total that the wallet showed and, in express mode, the customer details. A missing email, street, country or part of the name stops approval with an address error before a payment method exists. WooCommerce decides whether city and postcode are required. The wallet uses the address side reported by WooCommerce for an address refusal.

Express mode saves the full address through the cart before creating the payment method. After a validation error, retry once without the billing state if one was sent. Use the address that succeeded and call checkout once. Checkout sends the full addresses and refuses any changed revision or total. If WooCommerce and Stripe count a currency in different units, the shop offers no wallet. Tests with a real wallet need trusted HTTPS, and Apple Pay also needs a public, registered domain.

PayPal is stage 8. The gateway "WooCommerce PayPal Payments" 4.2.3 creates the PayPal order inside the checkout request and answers with a link to PayPal. When the customer returns to WordPress, or when a webhook of PayPal arrives, the gateway captures the money. The core reports the state `redirect` with this link, and the cart stays locked. The adapter accepts only the approval page on the exact host of PayPal.

PayPal cannot end an order that nobody approved, so `paypal.php` gives every PayPal order a ticket in the options table:

- The gateway can capture the money only while the ticket is open. The check sits in front of the HTTP request, so it covers the return page, webhooks, the next checkout request and every other code of the gateway.
- After saving the ticket, the plugin checks that the order is still unpaid and belongs to the same attempt. It saves the PayPal ID for the webhook, so the customer can close the tab after approval.
- A return needs the ticket for its token and order. Only one request can capture the money. If the webhook wins, the return leaves the payment alone.
- A cancellation, a failed order or a new checkout closes unused tickets. Before the core releases a failed or cancelled online order, it checks with the payment provider.
- While a capture is in progress or its result is unclear, both payment routes return `503`. After a lost reply the plugin waits 60 seconds before asking PayPal.
- If PayPal has the money, the gateway records the payment even after a cancellation. The merchant can then issue a refund. A partial refund still counts as money received. If the gateway leaves the order unpaid, the cart stays locked.
- Cleanup keeps tickets for unpaid orders and unresolved captures.
- Tresen always sets the intent `CAPTURE`, because with `AUTHORIZE` a later change of the order status moves the money.
- If the customer cancels at PayPal, or if the return fails, they arrive at the return URL of the shop.

The reCAPTCHA of the gateway needs a new token for every order. The adapter takes a function for that. There is no copy of the PayPal API, so the contract tests need the keys of a sandbox app, and CI skips them. These tests do not approve a payment, because that happens on the website of PayPal. On 2026-12-23 we paid in the example shop as a guest with a published test card. A second run cancelled the order first and paid in the old PayPal tab afterward, and the plugin captured no money.

## 5. WordPress integration

Load one MU plugin, `tresen.php`. At initialization, it validates the origins and the return URL from two constants. If a constant is missing or invalid, it turns off the affected capability and shows an actionable diagnostic.

- `cors.php` adds the exact origins to the list of WordPress. WooCommerce answers preflights, sets `Vary: Origin` and exposes `Cart-Token` itself, so Tresen does not repeat that. Without a valid cart token, WooCommerce accepts only listed origins.
- `returns.php` marks orders whose request comes from a listed origin, because the checkout block on WordPress also uses the Store API. It routes order-received returns of marked orders to the configured frontend with the reference in the URL fragment. Preserve gateway callbacks and original URLs for missing orders.
- `attempts.php` registers every checkout request in the options table and answers `POST /tresen/v1/attempt`. The daily session cleanup of WooCommerce deletes entries after 30 days, and entries without an order after one day. Everybody can create such entries, so a shop with much traffic limits the rate of this route and of the checkout route in its web server.
- `payments.php` adds `POST /tresen/v1/order/confirm` and `/cancel`. It calls `stripe.php` or `paypal.php` for the order’s gateway. Without them, an order waits at least two minutes after 3D Secure, because the gateway delays its webhook. Both routes need the order key. For Stripe, they hold the payment lock of the gateway and trust only the answer of Stripe. If Stripe gives no clear answer, both return `503`, so the client does not trust the status of the order. Before the client reports `failed` or `cancelled`, it asks `/confirm`. If the merchant cancelled the order, `/confirm` also ends the open payment at Stripe. If Stripe already has the money, the order counts as paid, and the merchant can issue a refund.
- `status.php` exposes the plugin version, protocol and WooCommerce version separately from protected order lookup. Accept credentials in the request body. Compare keys with `hash_equals`. For unknown orders and incorrect credentials, return identical `404` responses. Set `Cache-Control: no-store`. Return status, gateway, payment requirement, conflicting evidence and the total in the money format of the Store API. A shop PHP filter may add fields such as line items. Exclude personal data.

If the merchant put an order in the trash, all three order routes check and end
any open Stripe or PayPal payment with the same locks as cancellation. Leave the
order in the trash. Report `cancelled` after a clear answer that no money was
taken, so the core can reopen the cart. Keep the answer unclear if the provider
has money or could still take it.

CORS never replaces authentication. Keep credentials and request bodies out of logs.

## 6. Tests

- **Vitest** covers lazy bootstrap, caching, response validation, untrusted messages, money precision, revision rotation, token ordering, queue recovery, stale quantities and cart summaries. Test version gating, both total directions, simultaneous tabs, blocked storage, duplicate clicks, late responses, recovery branches, marker-only returns, payment-state mapping, order-received URLs, malicious redirects and SDK lifecycle.
- **PHPUnit** covers configuration, CORS, callback precedence, version reporting, authorization, uniform errors, totals and filter extensions.
- **Container contracts** pin WordPress, database and WooCommerce images. Run the MU plugin on 11.3.1 and 11.4.1 with synthetic runtime data. Exercise guest sessions, shipping, coupons, bank transfer, verification, locks and session conflicts. Assert server rejection of increases. Drop the POST response and call `recover()` without replay. Check reusable orders and empty carts. Fail CI on unavailable probes or drift in payloads, arguments, nested schemas, enums or gateways.
- **Stripe** runs with the real gateway plugin. In CI, `stripe-fake.php` answers instead of Stripe, so the tests need no account. With test keys, `pnpm test:stripe` runs the same tests against the Stripe sandbox.
- **Browser** tests run the example shop in Chromium. `pnpm test:nuxt` covers bank transfer, two tabs, a lost reply, a changed total and the return link. `pnpm test:nuxt:stripe` also pays in the Stripe sandbox and covers a declined card and the 3D Secure dialog with approval, failure, cancellation and a reload.

## 7. Build sequence

CI runs the checks that need no payment account. Run the sandbox checks separately. Package paths start under `packages/`.

| Stage | Files | Acceptance | Proposed command |
|---|---|---|---|
| 1. Workspace | Manifests, TypeScript and CI configuration | Node 26, strict TypeScript, MIT metadata, Vitest and framework-free core imports | `pnpm check` |
| 2. Transport | `core/src/{transport,queue,session,money,errors}.ts` | Lazy sessions, ordered writes, validated money and bounded reads | `pnpm test:transport` |
| 3. Cart | `core/src/{client,cart,cart-contents}.ts` | Complete summaries, serialized mutations and conflict recovery | `pnpm test:cart` |
| 4. WordPress | `wp/tresen.php`, `wp/tresen/{config,cors,returns,status}.php`, `wp/tests/` | PHPUnit setup, version probe, protected totals and safe returns | `pnpm test:php` |
| 5. Checkout | `core/src/checkout/`, `core/src/payments/bacs.ts`, `tests/contract/` | Version gate, client checks in both directions, server rejection of increases, verified transfer and lost-response recovery | `pnpm test:contract` |
| 6. Stripe | `core/src/payments/stripe.ts`, `wp/tresen/{attempts,stripe}.php`, `tests/contract/stripe*` | Payment, decline with retry, lost response, 3D Secure and its interruption | `pnpm test:contract`, `pnpm test:stripe` |
| 7. Nuxt | `nuxt/src/`, `examples/nuxt/`, integration docs | SSR isolation, cross-tab recovery, SDK lifecycle and safe old returns | `pnpm test:nuxt`, `pnpm test:nuxt:stripe` |
| 8. PayPal | `core/src/payments/paypal.ts`, `wp/tresen/{paypal,payments}.php`, `tests/contract/paypal*` | Redirect, cancellation, refused late captures and lost answers | `pnpm test:paypal` |

## 8. Compatibility and migration

Publish a tested gateway matrix. Keep selling and shipping countries independent. Delegate postal validation to the server. Before migration, require PayPal, wallet and operational parity. Replace superseded implementations completely.

If the connection between WordPress and Stripe breaks during a payment, or if the server stops, the Stripe gateway 11.3.0 saves no payment, although Stripe may still charge the card. So Tresen marks every payment with a hash of the order key. If the order names no payment, or only a failed one, the plugin looks through the payments that Stripe lists since the order started. It uses the list and not the search of Stripe, because the search can be a minute late.

- If Stripe has the money, the plugin finishes the order.
- If a payment is still open, the plugin saves it in the order, so `cancel()` can end it.
- If Stripe has no payment, `cancel()` cancels the order and the cart opens again.
- If the answer of Stripe got lost, the plugin waits 60 seconds before it trusts the list. During this time it returns `503`.
- If the list has more than 1,000 payments, or two payments are open, the plugin also returns `503`. Then the merchant must look at the order.

WooCommerce cancels unpaid orders after the time in "Hold stock". The plugin asks Stripe first, and it keeps the order while the answer is not clear.

In a Stripe sandbox, the list showed all of eight test payments before Stripe finished them. On December 23, 2026, each payment appeared at most 0.9 seconds after its request started. So an empty list after 60 seconds is strong evidence.

Known limit: Stripe documents no upper limit for this delay. If a saved payment belongs to another Stripe account, the plugin returns `503` until the merchant looks at the order.

If somebody cancels an order while the customer still confirms the payment, the gateway refunds the late payment. That needs working Stripe webhooks, and the filter `wc_stripe_auto_refund_cancelled_order` must not turn it off. Its duplicate protection covers only the same email address and cart.

# Tresen 0.1 — Architecture and build plan

## 1. Scope

Tresen is an MIT-licensed headless checkout for WooCommerce. It uses the official Store API. Build from scratch without incorporating GPL code.

Deliver guest checkout for physical products on a reproducible installation. Support a server-authoritative cart, coupons, addresses, shipping selection, bank transfer, optional Stripe cards, 3D Secure and verified confirmation.

Defer accounts, subscriptions, saved methods, wallets and PayPal. Exclude catalog management, search, inventory sync, custom shipping rules, offline carts and optimistic writes. Shops own UI, translations, consent, legal copy, withdrawal, analytics, newsletters and operations. React, GraphQL and deployment tooling are out of scope.

## 2. Packages and public API

| Package | Responsibility |
|---|---|
| `@tresen/core` | REST transport, sessions, cart, checkout, payment adapters and verification |
| `@tresen/nuxt` | Reactive bindings, storage, tab synchronization and returns |
| `@tresen/wp` | Configurable WordPress must-use plugins |

Each client owns its state. Inject browser APIs and gateway SDKs. Core has no Vue, React or Nuxt dependency.

### Proposed TypeScript surface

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
  cartItems?: string
  attempt?: {
    id: string
    revision: string
    gateway: string
    ref?: OrderRef
  }
}

interface SessionStorage {
  read(): Promise<Session | null>
  compareAndSet(
    previous: Session | null,
    next: Session | null
  ): Promise<boolean>
}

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
  quantity: number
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
  /** Changes when the items change. A checkout compares it with the reviewed cart. */
  revision: string
  items: readonly CartItem[]
  coupons: readonly string[]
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

type Result<T> =
  | { ok: true; value: T }
  | { ok: false; error: TresenError }

interface TresenError {
  kind: 'transport' | 'validation' | 'conflict'
      | 'session' | 'gateway' | 'protocol'
      | 'invalid-reference' | 'busy'
  code: string
  serverMessage?: string
  status?: number
  fields?: Readonly<Record<string, string>>
  delivery?: 'not-sent' | 'rejected' | 'unknown'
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
  shipping(packageId: number | string, rateId: string): CartResult
  applyCoupon(code: string): CartResult
  removeCoupon(code: string): CartResult
}

interface PaymentData {
  data: readonly {
    key: string
    value: string | boolean
  }[]
  extensions?: Record<string, unknown>
}

interface PaymentAdapter {
  readonly gateway: string
  prepare(customer: Customer, cart: Cart):
    Promise<Result<PaymentData>>
}

interface CheckoutInput {
  customer: Customer
  payment: PaymentAdapter
  reviewed: Pick<Cart, 'revision' | 'total'>
}

type Outcome =
  | {
      state: 'paid' | 'awaiting-transfer' | 'pending'
           | 'failed' | 'cancelled' | 'refunded'
      orderId: number
      total: Money
      /** Fields that the shop adds with its own PHP filter. */
      extra: Readonly<Record<string, unknown>>
    }
  | { state: 'unknown'; orderId?: number }
  | { state: 'check-email' }

interface CheckoutApi {
  submit(input: CheckoutInput): Promise<Result<Outcome>>
  verify(ref: OrderRef): Promise<Result<Outcome>>
  /** Null if no checkout is open. */
  recover(): Promise<Result<Outcome | null>>
  subscribe(listener: (state: CheckoutState) => void): () => void
}

type CheckoutState =
  | 'idle' | 'preparing' | 'submitting' | 'verifying'
  | Outcome['state'] | 'error'

declare function createClient(options: {
  storeApi: URL
  verificationApi: URL
  fetch: typeof fetch
  session: SessionStorage
  randomId: () => string
}): {
  cart: CartApi
  checkout: CheckoutApi
}
```

Stage 6 adds the payment result, `interpret()`, the actions `redirect` and `challenge`, their states and `allowedPaymentHosts`. Before card payments work, stage 6 must also solve two lockouts:

- If a card order never leaves the browser, the server has no proof of that. The cart then stays locked until its token expires.
- If the shop deletes the order of an open attempt, the status request returns 404 and the attempt stays open.

### Transport and cart

- If a token exists, bootstrap with `GET /cart` at startup. Otherwise wait for first cart use. Persist `Cart-Token` and reread it before requests. Guests need neither cookies nor a mandatory nonce.
- Set `cache: 'no-store'` on every request. Bound reads and cart writes separately. Retry transient reads at most once. Never replay writes.
- Validate every response. Reject malformed amounts, unsafe integers and invalid currency precision. Use integer minor units throughout. Preserve zero and three decimal places. Shops format amounts.
- Expose stable codes and field identifiers for localization. Treat `serverMessage` as untrusted plain text. Never render it as HTML.
- Serialize mutations, refreshes and checkout. Coalesce equivalent reads. Keep the queue usable after rejection. Order token updates and cart snapshots independently. When the server renews the token, keep `Session.id`. If the stored `Session.id` changed during a request, discard the response.
- If a token expires, the server answers with a new, empty cart. Compare the `user_id` claim of both tokens. If it differs, store nothing and return `cart-token-expired`. Without an attempt, the cart layer can start a new session with a new ID. With an attempt, never replace the session.
- Classify every failed write as `not-sent`, `rejected` or `unknown`. A `409` from checkout can mean that another checkout runs, so checkout must decide by the error code. After a write timeout, hold the queue until the reply arrives or a second limit ends.
- Before absolute quantity changes or removal, refresh and reject stale quantities. If a `409` contains a valid cart, adopt it.

Core creates all revisions locally with `randomId()`. The Store API supplies none.

- On creation and every committed session write, assign a fresh UUID to `Session.revision` for compare-and-set.
- When creating a session, generate `Session.cartRevision`. Expose it as `Cart.revision` across reloads. Before each item mutation, rotate it even if delivery later becomes uncertain. Also rotate it on observed external item changes.
- When reserving an attempt, copy the reviewed cart revision into `attempt.revision`. Keep it fixed until that attempt ends.

Nuxt supplies `useTresenCart()`, `useTresenCheckout()` and `useTresenOrder()` per application. Keep credentials outside SSR payloads. Share transactional session storage across tabs. On content-free change signals, focus and visibility changes, reread shared state.

## 3. Checkout state machine

**Uncertainty never authorizes another payment.**

The minimum WooCommerce version is **11.3.1**. Before submission, read the installed version from `status.php`. If missing, malformed or older, return a `protocol` error without posting. Never rely on repeat submissions returning an existing order.

| State or event | Required behaviour |
|---|---|
| Cart change during an open attempt | Reject it with `busy`. Send nothing. |
| `idle → preparing` | Guard immediately. Snapshot the reviewed revision and total before awaiting anything. |
| `preparing` | Validate input, update addresses and refresh. Check shipping and gateway availability. If revision, amount, currency or precision differs, require renewed confirmation. Prepare payment. |
| `submitting` | Atomically reserve the matching revision with a unique attempt ID and gateway. If storage fails or another attempt exists, stop. Send one checkout POST. |
| Proven pre-payment rejection | Release only the matching attempt. Return a structured error and enter `error`. |
| Order reference received | Before verification, challenge or redirect, persist it alongside the shared attempt. |
| `challenging` / `redirect` | Execute the validated action once. |
| `verifying` | Poll the status endpoint within a fixed budget. Verify every challenge result. |
| `declined` with payable `pending` | Only an explicit SDK refusal qualifies. Release the matching attempt and enter `error` with a `gateway` error. Allow manual resubmission. |
| Other `pending`, including after `completed` | Keep the lock and credentials. Allow status checks only. |
| `unknown` | Keep the lock. Offer `recover()`. |
| `check-email` | End the matching attempt. Suggest checking the order email. Make no payment claim. |
| Verified terminal outcome | Return order ID and actual total with currency. Reconcile the matching cart and release its attempt. |

### Totals and lost responses

Send the reviewed amount as a digits-only minor-unit string in `expected_total`. After the client comparison, the server rejects only increases. If `woocommerce_rest_checkout_total_mismatch` occurs, refresh and require confirmation. On `woocommerce_rest_checkout_order_locked` or `woocommerce_rest_checkout_session_changed`, enter `unknown`. Another checkout may be processing.

Only an allowlist of server codes proves a rejection before the payment. After dispatch, treat network loss, unreadable responses and ambiguous errors as `unknown`. A generic payment error cannot establish rejection. Never automatically retry checkout, even after authentication errors. On timeout, enter `unknown` and keep the late response handler. Match updates by attempt ID. Never unlock on elapsed time. Across devices or storage resets, browser coordination cannot guarantee exactly-once execution.

### Recovery and verification

After reload or tab closure, restore the shared attempt. If it contains a reference, `recover()` calls `verify` directly. Otherwise call `GET /checkout` with the same cart token.

- If a valid `order_id` and `order_key` exist, persist them together and verify. Only eligible drafts or reusable unpaid orders are available here. Reuse depends on cart and session checks.
- If the response has zero ID and an empty key, refresh the same session's cart. Only a confirmed empty cart yields `check-email`.
- If the session expired, end the attempt with `check-email`, because the server finished all its requests long ago.
- Otherwise remain `unknown`. If recovery stays inconclusive, request merchant reconciliation.

Bank transfers and free orders are the exception, because no gateway can charge the customer. If all four checks in seven seconds find no order and a filled cart, `recover()` ends the attempt with `order-not-placed`. If the order exists and all four checks show that its payment never started, `recover()` ends the attempt with `payment-not-started`. The next try reuses that order.

Before analytics starts, consume return credentials and strip sensitive URL parameters. If an explicit reference differs from the stored one, show that order and leave the attempt alone. Invalid credentials stop verification without releasing the attempt.

For an open attempt, require the expected gateway before any claim except `failed`, `cancelled` and `refunded`. If evidence conflicts or the order is still a draft, keep `unknown`. For `paid`, require `processing` or `completed` and `needs_payment === false`. Map bank transfer `on-hold` to `awaiting-transfer` and online `on-hold` to `pending`. Preserve verified `failed`, `cancelled` and `refunded` separately. Never infer success from storage, redirects or SDK results.

After confirmation, refresh the cart. Retire only the matching revision. If ownership is uncertain, skip destructive cleanup. Cleanup failure cannot reverse a verified outcome.

## 4. Payment adapters

Export adapters through optional core subpaths. Start with bank transfer (`bacs`). For order-received URLs and any URL outside the gateway allowlist, skip navigation and verify without a redirect error. Only follow absolute HTTPS URLs with an exact configured gateway host, no credentials and the default port.

For Stripe cards (`stripe`), inject a narrow Stripe.js interface. Nuxt owns loading, mounting and disposal. After a loading timeout, accept late SDK success. Use deferred payment methods and one response parser. Run `handleNextAction` for 3D Secure. If the intent still requires action (`requires_action`), call `confirmCardPayment` once. On network errors or ambiguous SDK failures, reject `run()` and verify under lock. Never persist intent secrets.

Later, test wallet shipping, amount synchronization and confirmation separately. For PayPal Payments (`ppcp-gateway`), bind the advertised ID. Obtain fresh reCAPTCHA tokens per attempt and support explicit v2 challenges. Report missing approval redirects. After confirmed cancellation, restore the matching cart without overwriting newer items.

## 5. WordPress integration

Load one MU plugin, `tresen.php`. At initialization, it validates the origins and the return URL from two constants. If a constant is missing or invalid, it turns off the affected capability and shows an actionable diagnostic.

- `cors.php` adds the exact origins to the list of WordPress. WooCommerce answers preflights, sets `Vary: Origin` and exposes `Cart-Token` itself, so Tresen does not repeat that. Without a valid cart token, WooCommerce accepts only listed origins.
- `returns.php` marks orders whose request comes from a listed origin, because the checkout block on WordPress also uses the Store API. It routes order-received returns of marked orders to the configured frontend with the reference in the URL fragment. Preserve gateway callbacks and original URLs for missing orders. Defer classic filters and cancellation markers until PayPal.
- `status.php` exposes the installed WooCommerce version separately from protected order lookup. Accept credentials in the request body. Compare keys with `hash_equals`. For unknown orders and incorrect credentials, return identical `404` responses. Set `Cache-Control: no-store`. Return status, gateway, payment requirement, conflicting evidence and the total in the money format of the Store API. A shop PHP filter may add fields such as line items. Exclude personal data.

CORS never replaces authentication. Keep credentials and request bodies out of logs.

## 6. Tests

- **Vitest** covers lazy bootstrap, caching, response validation, untrusted messages, money precision, revision rotation, token ordering, queue recovery, stale quantities and cart summaries. Test version gating, both total directions, simultaneous tabs, blocked storage, duplicate clicks, late responses, recovery branches, marker-only returns, payment-state mapping, order-received URLs, malicious redirects and SDK lifecycle.
- **PHPUnit** covers configuration, CORS, callback precedence, version reporting, authorization, uniform errors, totals and filter extensions.
- **Container contracts** pin WordPress, database and WooCommerce images. Run the MU plugins on 11.3.1 and 11.4.1 with synthetic runtime data. Exercise guest sessions, shipping, coupons, bank transfer, verification, locks and session conflicts. Assert server rejection of increases. Drop the POST response and call `recover()` without replay. Check reusable orders and empty carts. Fail CI on unavailable probes or drift in payloads, arguments, nested schemas, enums or gateways.
- **Stripe sandbox** gates support on verified success, explicit decline with retry, network loss under lock, `confirmCardPayment` after `requires_action`, locked `pending` until webhook confirmation and interrupted returns.

## 7. Build sequence

Each stage adds a required CI check. Keep earlier checks running. Package paths start under `packages/`.

| Stage | Files | Acceptance | Proposed command |
|---|---|---|---|
| 1. Workspace | Manifests, TypeScript and CI configuration | Node 26, strict TypeScript, MIT metadata, Vitest and framework-free core imports | `pnpm check` |
| 2. Transport | `core/src/{transport,queue,session,money,errors}.ts` | Lazy sessions, ordered writes, validated money and bounded reads | `pnpm test:transport` |
| 3. Cart | `core/src/{client,cart,cart-contents}.ts` | Complete summaries, serialized mutations and conflict recovery | `pnpm test:cart` |
| 4. WordPress | `wp/tresen.php`, `wp/tresen/{config,cors,returns,status}.php`, `wp/tests/` | PHPUnit setup, version probe, protected totals and safe returns | `pnpm test:php` |
| 5. Checkout | `core/src/checkout/`, `core/src/payments/bacs.ts`, `tests/contract/` | Version gate, client checks in both directions, server rejection of increases, verified transfer and lost-response recovery | `pnpm test:contract` |
| 6. Stripe | `core/src/payments/stripe.ts`, sandbox suite | Explicit declines allow retry. After `completed`, `pending` stays locked. | `pnpm test:stripe` |
| 7. Nuxt | `nuxt/src/`, `examples/nuxt/`, integration docs | SSR isolation, cross-tab recovery, SDK lifecycle and safe old returns | `pnpm test:nuxt` |

## 8. Compatibility and migration

Publish a tested gateway matrix. Keep selling and shipping countries independent. Delegate postal validation to the server. Before migration, require PayPal, wallet and operational parity. Replace superseded implementations completely.

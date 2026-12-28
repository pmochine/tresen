# Orders and recovery

<img src="images/recovery.webp" width="100%" alt="The headless innkeeper asks for a moment on the phone while a chain locks the cash register">

Most orders are simple: the customer pays, and you say thank you. This page is about the other ones.

**Uncertainty never authorizes another payment.** If nobody knows yet whether the money moved, the cart stays locked.

- [Read the result](#read-the-result)
- [Continue an open payment](#continue-an-open-payment)
- [Handle errors](#handle-errors)
- [Damaged browser storage](#damaged-browser-storage)

## Read the result

Check `result.ok` first. On error, use `result.error.code` for your message.
`serverMessage` can contain HTML entities. Import `decodeHtmlEntities` from
`@tresen/core` to decode common named entities and numeric references once.
Core keeps the original message. Show the decoded result as text and never
render it as HTML. If the cart or total changed, show the new cart and ask for
confirmation again. Never replay a checkout POST.

A successful call gives you an outcome. Check its `state` before showing a receipt.

| State | What the shop should do |
|---|---|
| `paid` | Confirm the order. No payment is due. |
| `awaiting-transfer` | Show transfer instructions. Wait for the money before shipping. |
| `on-hold` | Acknowledge the order. Review or capture the payment before shipping. |
| `redirect` | Open `outcome.url` in the same tab. Recover on return. |
| `pending` | The order exists. Check again with `recover()`. Keep payment locked. |
| `unknown` | The result is unclear. Keep payment locked. Recover or ask the shop to investigate. |
| `failed` | Explain the failure. Let the customer choose whether to try again. |
| `cancelled` | Show the cancellation. If `serverMessage` is set, show it too. The customer can start again. |
| `refunded` | Show the refund. Do not ship. |
| `check-email` | The order is gone. Ask the customer to check their email or contact the shop before ordering again. |

A payment gateway can refuse an order without a failed payment. For example, the
WooCommerce Stripe Payment Gateway can refuse a second order with the same email address and cart
after the first one was paid. Core then returns `cancelled` with the reason in `serverMessage`.
Show this text, because the customer may not need to pay again.

For an open payment, `checkout.cancel()` asks the provider to stop it.
Check the returned outcome. A cancellation request can still return `paid`,
`awaiting-transfer` or `on-hold`. Then it came too late. Tell the customer that the order
was placed and stays valid, because a plain "Thank you" looks like a mistake.
For an order in the trash, the plugin checks the provider before reporting
`cancelled`. An order counts as `paid` only if WooCommerce reports a payment
date and says no payment is needed. So an order with cash on delivery stays `unknown`.
If the merchant changes the payment method of an order while its Stripe or PayPal
payment is open, the result stays `unknown`, also after a cancellation. The merchant
must check the payment at the provider and then set the first payment method again.
Use `checkout.verify(ref)` to check a specific order. Keep the order key private.
Use the verified total for the receipt. Amounts are integers in minor units.

To show progress, read `state` from `useTresenCheckout()`, or `shop.get().checkout.state` without Nuxt and React.
It becomes for example `preparing`, `submitting`, `challenging` (3D Secure) and `verifying`.

## Continue an open payment

While `open` of the checkout is true, the cart stays locked across tabs.
In the tab that orders, it is true from the click on `submit()`. Disable the cart buttons on every page while it is true.
If no step is running, offer `recover()` and `cancel()`. A running step has the `state` `preparing`, `submitting`, `challenging` or `verifying`. Check the [outcome](#read-the-result) of each call.
Never submit again to find out what happened.
Do not watch `open` to trigger recovery. That can stop an order another tab is sending.

When the checkout page opens, call `recover()`. It continues a payment that a reload interrupted. If there is none, the result has the value `null`. Then `error` and `outcome` still show an earlier try that failed, because the customer can have left the page before the answer arrived. The next `submit()` replaces them.

## Handle errors

Look at `error.code` and write your own message for the customer.

| Code | What happened | What to do |
|---|---|---|
| `cart-changed`, `total-changed` | The cart, its shipping rate or its total is not the one that the customer saw. No order was sent. | Show the updated cart and ask again. |
| `woocommerce_rest_checkout_total_mismatch` | The total rose after the last check, so WooCommerce refused the order. | Show the updated cart and ask again. |
| `plugin-too-old`, `plugin-too-new` | The plugin and the packages do not fit together. No order was sent. | Check the installed versions. |
| `payment-preparation-failed` | The payment method broke down before the order, or needed longer than 120 seconds. No order was sent, and a late answer sends none. A declined card has the code of Stripe instead. | Offer another try. |
| `session-damaged` | The browser storage is damaged. | Read [the next section](#damaged-browser-storage) first. |

## Damaged browser storage

`session-damaged` means Tresen could not read the saved cart or payment
attempt. It keeps the saved data. If a customer may have paid, ask them to
check their order email or contact the shop before ordering again. The shop
can verify the order with the payment provider. Clearing the data can hide
an open payment or an order that was already paid.

After the shop checks the payment, you can offer a button labelled **Start
again**. Ask the customer to confirm that this discards the saved cart.
Capture the value of the `tresen:session` local storage entry, then call
`refresh()` and check for `session-damaged`. Hold the `tresen:session` Web
Lock while you compare the current value with the one you captured and
remove that entry. If the value has changed or any step fails, show the
error and leave the entry alone. Reload after a successful removal so the
customer can build a new cart. Keep order links and other saved data.

---

← [Payments](payments.md) · [WordPress plugin](../packages/wp/README.md) →

# Changelog

The npm packages and the WordPress plugin always have the same version.

## 0.2.2

- Fixed in the WordPress plugin: on shared hosting, WordPress often did not show a new version of Tresen. GitHub allows only 60 API requests per hour and IP address, and many sites share one address there. Now the plugin reads a file of the release, which does not count toward that limit.
- If your shop has an older version and WordPress does not show this one, upload the ZIP of this release by hand.
- The npm packages did not change, and the protocol stays the same.

## 0.2.1

- New in the WordPress plugin: a German translation for the plugin page, **WooCommerce > Tresen**, the messages for administrators and the private order notes.
- The description on the plugin page now says what Tresen does for a shop.
- The npm packages did not change, and the protocol stays the same.

## 0.2.0

- **Breaking for the WordPress plugin:** it is now a normal plugin and no longer a must-use plugin. [Move from version 0.1.0](packages/wp/README.md#move-from-version-010) before you use this version.
- New in the WordPress plugin: WordPress shows new versions of Tresen on its plugin page.
- New in the WordPress plugin: the page **WooCommerce > Tresen** shows if the setup is complete and which order came last through Tresen.
- The npm packages did not change. The protocol between the plugin and the packages stays the same, so packages of version 0.1.0 also work with this plugin.

## 0.1.0

- Fixed in the WordPress plugin: a second order was possible with a bank transfer or a free order. It needed a lost reply while the server still worked on the first order. Now the cart stays locked until that request ends, or for ten minutes if the server stopped it.
- Fixed in the WordPress plugin: if Stripe reported another amount or currency for a card payment without 3D Secure, the order still counted as paid. Now the order goes on hold with a private note, and the merchant decides.
- Fixed: if the merchant changed the payment method of an order and cancelled it, the cart opened again although its Stripe or PayPal payment was still open.
- **Breaking:** `reviewed` in `submit()` now needs `rates`, so pass the whole cart. Without them, `submit()` sends nothing and returns `reviewed-rates-missing`.
- Fixed: an order could use a shipping rate that another tab chose at the same price. Now `submit()` asks again.
- Fixed: in express mode, a late reply for an earlier address removed the state from the current shipping address.
- Fixed: the wallet stayed `ready` after the cart changed to a total that Stripe cannot charge, and a click did nothing. Now it reports `unavailable` until the cart fits again.
- Fixed: if the browser storage was full, the confirmation page could show an earlier order of the same tab.
- Fixed: a bank transfer order with a payment date that the shop put on hold asked the customer to pay again. Now its state is `on-hold`.
- Fixed in the WordPress plugin: `cancel()` could open the cart although a second Stripe payment for the same order had succeeded. If the bank refused the first payment at the same moment, the plugin now looks for the second one too.
- Fixed in the WordPress plugin: after a lost answer of Stripe, a second answer, a timeout of a proxy or a success without a payment ended the wait of 60 seconds too early.
- Fixed in the WordPress plugin: if PayPal reported a captured payment and later showed the order only as approved, `cancel()` opened the cart. Now it stays locked until PayPal shows the capture. If PayPal showed the capture once and the order stayed unpaid, for example after a partial refund, the cart also stays locked.
- Fixed in the WordPress plugin: a customer who came back after 30 days could hear that a paid order was never placed. The plugin now remembers every checkout request that placed an order.
- Fixed in the WordPress plugin: if PayPal captured another amount or currency, the order still counted as paid. Now the order goes on hold with a private note, and the merchant decides.
- Fixed in the WordPress plugin: after an order was on hold because of other money and the merchant opened it again, a later payment or review could stay blocked.
- Fixed: `submit()` sent a payment for an order that no longer needed one, or none for an order that now needed one. Just before the order, the cart can change at the same total. Now `submit()` asks again.
- Fixed: if the browser storage was full and the merchant changed an open card order to bank transfer, the confirmation page asked for a transfer although the card payment could still succeed. Now its state is `unknown`. If the page cannot read the browser storage, a bank transfer order is also `unknown`.
- Fixed in the WordPress plugin: if an order of an online gateway other than Stripe card or PayPal failed or was cancelled, the cart opened although nobody had asked the provider. Now the result is `unknown`, and [the merchant must check the payment](docs/payments.md#other-online-gateways).
- Fixed: while an order was on its way, the cart buttons of the same tab still worked and did nothing. Now `open` is true from the click on `submit()`.
- Fixed: after a lost reply to a cart change, the page showed the old quantity, and a second try added too much. Now it reads the cart again.
- Fixed: if an order failed after the customer left the checkout, `recover()` removed the error before anybody saw it. Now the error stays until the next result.
- Fixed in the examples: the JavaScript shop let the customer change the address while it was saved, so the order could go to another address than the page showed.
- Fixed in the examples: a cancellation that came too late ended with a plain "Thank you". Now the page says that the order stays valid.
- Fixed in the examples: if the shop did not answer, the page called the cart empty. Now it offers another try.
- Fixed in the examples: a sold out item has a message with its name, and the customer sees texts and no error codes.
- Fixed in the examples: if two tabs order at the same time, each one explains what happened to the order.
- Fixed in the examples: the keyboard keeps its place after each step, and a refused postcode or email is marked.

## 0.1.0-alpha.1

The first version. It takes guest orders of physical products.

- Packages for Nuxt, React and plain JavaScript, on top of a core without a framework
- The WordPress plugin that checks orders and payments on the server
- Bank transfer, cards, Google Pay and Apple Pay through Stripe, and PayPal. [What works today](README.md#what-works-today) shows how each one was tested.
- Four example shops that start with one command

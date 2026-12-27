# Example shop

A small Nuxt shop that shows a full checkout with Tresen. It runs only on your computer, with an empty WordPress in containers and the test mode of Stripe.

## Start

You need Docker, pnpm, Node 26, OpenSSL and a Stripe sandbox.

1. Copy `tests/contract/.env.example` to `tests/contract/.env.stripe` and add the test keys of your sandbox. The script refuses live keys.
2. Run `pnpm install`.
3. Run `pnpm example`.
4. Open http://localhost:3000.

To stop the shop, press Ctrl+C. This deletes the containers and all orders in them.

## Try it

The checkout lists the test cards. Use any date in the future and any three digits as the code.

| Try this | What happens |
|---|---|
| Pay with 4242 4242 4242 4242 | The order is paid. |
| Pay with 4000 0000 0000 3220 and press Complete | The bank approves, and the order is paid. |
| The same card, but press Fail or Cancel | The payment fails, and the cart opens again. |
| The same card, but reload the page while the dialog is open | The cart stays locked. You can check the payment again or cancel it. |
| Pay with 4000 0000 0000 0002 | The bank declines the card, and you can try another one. |
| Open the shop in a second tab | Both tabs show the same cart. |

To see Google Pay, run `pnpm example:https`. Then open https://localhost:3000. If your browser does not trust the certificate of the development server, the button does not appear. Google Pay must also be on in the payment settings of your Stripe test account. Apple Pay needs a public domain that you registered at Stripe, so it does not appear here.

To see PayPal, create a sandbox app at PayPal and put its values into `tests/contract/.env.paypal`. The names are in `.env.example`. Pay with a personal sandbox account of PayPal.

The example decodes server messages before showing them as text. If the saved
checkout is damaged, it asks the customer to check the payment before starting
again. See [damaged browser storage](../../packages/nuxt/README.md#damaged-browser-storage).

Never enter a real card.

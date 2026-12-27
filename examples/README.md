# Example shops

The same small shop, built four times. It shows a full checkout with Tresen and runs only on your computer, with an empty WordPress in containers. No real money can move.

| Command | Built with | Code |
|---|---|---|
| `pnpm example` | Nuxt | [nuxt](nuxt) |
| `pnpm example next` | Next.js | [next](next) and [react-pages](react-pages) |
| `pnpm example tanstack` | TanStack Start | [tanstack](tanstack) and [react-pages](react-pages) |
| `pnpm example javascript` | Plain JavaScript | [javascript](javascript) |

## Start

You need Docker, pnpm, Node 26 and OpenSSL. You do not need a payment account.

1. Run `pnpm install`.
2. Run one of the commands above, for example `pnpm example`. The first start downloads WordPress and takes a few minutes.
3. Open http://localhost:3000, add some tea and order by bank transfer.

To stop the shop, press Ctrl+C. This deletes the containers and all orders in them.

## Try cards

To pay by card, you need a free Stripe account with a sandbox. Copy `tests/contract/.env.example` to `tests/contract/.env.stripe`, add the test keys of your sandbox and start the shop again. The script refuses live keys.

The checkout then lists the test cards. Use any date in the future and any three digits as the code.

| Try this | What happens |
|---|---|
| Pay with 4242 4242 4242 4242 | The order is paid. |
| Pay with 4000 0000 0000 3220 and press Complete | The bank approves, and the order is paid. |
| The same card, but press Fail or Cancel | The payment fails, and the cart opens again. |
| The same card, but reload the page while the dialog is open | The cart stays locked. You can check the payment again or cancel it. |
| Pay with 4000 0000 0000 0002 | The bank declines the card, and you can try another one. |
| Open the shop in a second tab | Both tabs show the same cart. |

## Try wallets and PayPal

The JavaScript shop shows no wallets and no PayPal. The other shops do.

To see Google Pay, run `pnpm example:https`. It starts the Nuxt shop. Then open https://localhost:3000. If your browser does not trust the certificate of the development server, the button does not appear. Google Pay must also be on in the payment settings of your Stripe test account. Apple Pay needs a public domain that you registered at Stripe, so it does not appear here.

To see PayPal, create a sandbox app at PayPal and put its values into `tests/contract/.env.paypal`. Copy only the `PAYPAL_` lines of `.env.example`. Pay with a personal sandbox account of PayPal.

The example decodes server messages before showing them as text. If the saved
checkout is damaged, it asks the customer to check the payment before starting
again. See [damaged browser storage](../docs/orders-and-recovery.md#damaged-browser-storage).

Never enter a real card.

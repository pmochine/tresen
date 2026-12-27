# Contributing to Tresen

Thank you for your help. Tresen moves other people's money, so we prefer small changes with a test.

## Before you start

- For a bug, open an issue with the versions and the steps.
- For a larger change, open an issue first, so nobody works for nothing.
- For a security problem, follow [the security policy](SECURITY.md).

Never post keys, order links or customer data. An order link lets anyone read the status of that order and stop its open payment.

## Set up

You need Node 26, pnpm 12.29.0, Composer and PHP 8.4.1 or later. The plugin itself runs on PHP 8.2.

```sh
pnpm install
pnpm check
```

`pnpm check` runs the types, the TypeScript tests, the PHP tests and the build.

## Test against a real WooCommerce

These commands need Docker. They start an empty shop in containers and delete it afterward.

| Command | What it tests |
|---|---|
| `pnpm test:contract` | The core and the plugin against real WooCommerce versions |
| `pnpm test:browser` | The four example shops in a browser. For one of them, add its name, for example `pnpm test:browser next`. |
| `pnpm test:stripe`, `pnpm test:paypal` | Payments in your own sandbox. Copy the matching lines of `tests/contract/.env.example` to `.env.stripe` or `.env.paypal` in the same folder. |

Before the first browser test, install the browser with `pnpm exec playwright install chromium`.

`pnpm test:pack` needs no Docker. It installs the packages as a shop does and compiles the code examples of the documentation.

## Add your framework

For this you need only Docker, Node 26, pnpm and OpenSSL, but no PHP. On Windows, use WSL, because the scripts need Bash.

Every example is the same small shop, so the same browser tests run against all of them. You add a shop, not a new checkout.

1. Open an issue with the form "Framework", so two people do not build the same one.
2. Copy the example that is closest to your framework. For a React framework, start with `examples/tanstack` and reuse the pages in `examples/react-pages`. For all others, start with `examples/javascript`.
3. Keep the texts, the labels and the `data-test` attributes, because the tests look for them. The styles come from `examples/shared`.
4. Add your example to the list of names in `examples/start.sh` and in `tests/browser/run.sh`. The second file also needs the command that starts the server of your build.
5. Run `pnpm test:browser <name>` until every test passes.
6. In the README, change the status of your framework to "Tested in a browser".

[The JavaScript guide](docs/javascript.md#use-it-with-another-framework) shows how to connect the shop to the state of a framework. If a framework needs its own package, as Nuxt and React do, please discuss it in the issue first.

## Send a pull request

1. Add a test that fails without your change.
2. Run `pnpm check`.
3. If the behavior changes, update the documentation in the same pull request.

[AGENTS.md](AGENTS.md) lists the rules for the code. The most important one: **uncertainty never authorizes another payment.**

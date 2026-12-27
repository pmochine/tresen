# Contributing to Tresen

Thank you for your help. Tresen moves other people's money, so we prefer small changes with a test.

## Before you start

- For a bug, open an issue with the versions and the steps.
- For a larger change, open an issue first, so nobody works for nothing.
- For a security problem, follow [the security policy](SECURITY.md).

Never post keys, order links or customer data. An order link lets anyone read the status of that order.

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

`pnpm test:pack` needs no Docker. It installs the packages as a shop does and compiles the code examples of the documentation.

## Send a pull request

1. Add a test that fails without your change.
2. Run `pnpm check`.
3. If the behavior changes, update the documentation in the same pull request.

[AGENTS.md](AGENTS.md) lists the rules for the code. The most important one: **uncertainty never authorizes another payment.**

# Changelog

The npm packages and the WordPress plugin always have the same version.

## Unreleased

- Fixed in the WordPress plugin: a second order was possible with a bank transfer or a free order. It needed a lost reply while the server still worked on the first order. Now the cart stays locked until that request ends, or for ten minutes if the server stopped it.

## 0.1.0-alpha.1

The first version. It takes guest orders of physical products.

- Packages for Nuxt, React and plain JavaScript, on top of a core without a framework
- The WordPress plugin that checks orders and payments on the server
- Bank transfer, cards, Google Pay and Apple Pay through Stripe, and PayPal. [What works today](README.md#what-works-today) shows how each one was tested.
- Four example shops that start with one command

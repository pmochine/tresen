# Rules for contributors and agents

- This repository will become public. Never add customer names, customer domains, personal data, order data, prices, keys, server paths, or notification topics. This also applies to commit messages, tests, and fixtures.
- Do not copy code from GPL projects such as WooNuxt. The license is MIT.
- Do not use "Woo" or "WooCommerce" in package names or product names. "for WooCommerce" in a description is allowed.
- `packages/core` and `packages/browser` have no dependency on Vue, React, or Nuxt. Behavior belongs there. `packages/nuxt` and `packages/react` only connect it to the framework.
- Amounts are integers in minor units (cents). Never use floating point for money.
- When you replace code, delete the old path. Do not add aliases or silent fallbacks.
- Do not push, publish to npm, or create a remote. The maintainer does this.

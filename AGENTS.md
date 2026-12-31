# Rules for contributors and agents

- This repository is public. Never add customer names, customer domains, personal data, order data, prices, keys, server paths, or notification topics. This also applies to commit messages, tests, and fixtures.
- Do not copy code from GPL projects such as WooNuxt. The license is MIT.
- Do not use "Woo" or "WooCommerce" in package names or product names. "for WooCommerce" in a description is allowed.
- `packages/core` and `packages/browser` have no dependency on Vue, React, or Nuxt. Behavior belongs there. `packages/nuxt` and `packages/react` only connect it to the framework.
- Amounts are integers in minor units (cents). Never use floating point for money.
- When you replace code, delete the old path. Do not add aliases or silent fallbacks.
- The plugin updates itself in shops, but the npm packages do not. If a change raises `protocol`, write this at the top of the changelog.
- Do not publish to npm, create a release or push to `main`. The maintainer does this. If you contribute, push to your own fork.

#!/usr/bin/env bash
# Runs the example shop in a real browser. With the argument "stripe" it uses the sandbox of Stripe
# and also runs the card tests. The script needs Docker, pnpm and openssl.
set -euo pipefail
cd "$(dirname "$0")"
# The build must not see the keys.
pnpm --dir ../.. build
pnpm --dir ../../examples/nuxt build
if [ "${1:-}" = stripe ]; then . ../contract/keys.sh; fi
. ../contract/shop.sh
server=
stop() {
  if [ -n "$server" ]; then kill "$server" 2>/dev/null || true; fi
  clean
}
trap stop EXIT
start_shop "${WOO_VERSION:-11.4.1}"
# The page needs only the publishable key.
env -u STRIPE_TEST_SECRET_KEY HOST=127.0.0.1 PORT=3000 NUXT_PUBLIC_TRESEN_STRIPE_KEY="$STRIPE_TEST_PUBLISHABLE_KEY" \
  node ../../examples/nuxt/.output/server/index.mjs &
server=$!
wait_for curl --fail --silent http://localhost:3000
SANDBOX="${1:-}" pnpm --dir ../.. exec playwright test --config tests/browser/playwright.config.ts ${TEST_FILES:-}

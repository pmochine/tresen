#!/usr/bin/env bash
# Runs the same tests against each example shop in a real browser. It needs Docker, pnpm and openssl.
# Usage: run.sh [stripe] [nuxt] [next] [tanstack] [javascript]. Without a name, it tests all of them.
# With "stripe", it uses the sandbox of Stripe and also runs the card tests.
set -euo pipefail
cd "$(dirname "$0")"
sandbox=
if [ "${1:-}" = stripe ]; then sandbox=stripe; shift; fi
if [ $# -eq 0 ]; then set -- nuxt next tanstack javascript; fi
# The build of the packages must not see the keys.
pnpm --dir ../.. build
if [ "$sandbox" = stripe ]; then . ../contract/keys.sh; fi
apps=("$@")
. ../contract/shop.sh
server=
stop_server() {
  if [ -n "$server" ]; then kill "$server" 2>/dev/null || true; wait "$server" 2>/dev/null || true; fi
  server=
}
stop() {
  stop_server
  clean
}
trap stop EXIT

# The examples need only the publishable key. Each framework reads it from its own variable.
in_example() {
  env -u STRIPE_TEST_SECRET_KEY HOST=127.0.0.1 PORT=3000 NEXT_TELEMETRY_DISABLED=1 NUXT_PUBLIC_TRESEN_STRIPE_KEY="$STRIPE_TEST_PUBLISHABLE_KEY" \
    NEXT_PUBLIC_STRIPE_KEY="$STRIPE_TEST_PUBLISHABLE_KEY" VITE_STRIPE_KEY="$STRIPE_TEST_PUBLISHABLE_KEY" "$@"
}
for app in "${apps[@]}"; do in_example pnpm --dir "../../examples/$app" build; done
start_shop "${WOO_VERSION:-11.4.1}"
for app in "${apps[@]}"; do
  echo "Testing the example $app."
  # "exec" makes the server the direct child, so stop_server ends it and frees the port.
  case "$app" in
    nuxt | tanstack) command=(node .output/server/index.mjs) ;;
    next) command=(node node_modules/next/dist/bin/next start --hostname 127.0.0.1 --port 3000) ;;
    javascript) command=(node node_modules/vite/bin/vite.js preview --host 127.0.0.1 --port 3000 --strictPort) ;;
  esac
  (cd "../../examples/$app" && exec env -u STRIPE_TEST_SECRET_KEY HOST=127.0.0.1 PORT=3000 \
    NUXT_PUBLIC_TRESEN_STRIPE_KEY="$STRIPE_TEST_PUBLISHABLE_KEY" "${command[@]}") &
  server=$!
  wait_for curl --fail --silent http://localhost:3000
  SANDBOX="$sandbox" pnpm --dir ../.. exec playwright test --config tests/browser/playwright.config.ts ${TEST_FILES:-}
  stop_server
done

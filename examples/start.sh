#!/usr/bin/env bash
# Starts an example shop with an empty WordPress in containers. Stop it with Ctrl+C.
# Usage: start.sh [nuxt|next|tanstack|javascript] [https]
# The shop is only for this computer. It uses synthetic data. Without Stripe keys, it offers only bank transfer.
set -euo pipefail
cd "$(dirname "$0")"
app="${1:-nuxt}"
case "$app" in
  nuxt | next | tanstack | javascript) ;;
  *) echo "There is no example with the name $app. Use nuxt, next, tanstack or javascript." >&2; exit 1 ;;
esac
if [ "${2:-}" = https ] && [ "$app" != nuxt ]; then echo "Only the Nuxt example runs with HTTPS." >&2; exit 1; fi
NAME=tresen-example
# The build must not see the keys.
pnpm --dir .. build
if [ -f ../tests/contract/.env.stripe ]; then . ../tests/contract/keys.sh; fi
. ../tests/contract/paypal-keys.sh
# Google Pay needs HTTPS, so this creates a certificate that only the development server uses.
dev_options=()
shop_origin=http://localhost:3000
if [ "${2:-}" = https ]; then
  dev_options=(--https)
  shop_origin=https://localhost:3000
fi
. ../tests/contract/shop.sh

trap clean EXIT
echo "Starting WordPress. This takes about a minute."
start_shop "${WOO_VERSION:-11.4.1}"
echo "Open $shop_origin"
# The page needs only the publishable key. Each framework reads it from its own variable.
env -u STRIPE_TEST_SECRET_KEY -u PAYPAL_SANDBOX_SECRET NUXT_PUBLIC_TRESEN_STRIPE_KEY="$STRIPE_TEST_PUBLISHABLE_KEY" \
  NEXT_PUBLIC_STRIPE_KEY="$STRIPE_TEST_PUBLISHABLE_KEY" VITE_STRIPE_KEY="$STRIPE_TEST_PUBLISHABLE_KEY" NEXT_TELEMETRY_DISABLED=1 \
  pnpm --dir "$app" dev ${dev_options[@]+"${dev_options[@]}"}

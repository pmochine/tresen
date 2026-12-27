#!/usr/bin/env bash
# Starts the example shop with an empty WordPress in containers. Stop it with Ctrl+C.
# The shop is only for this computer. It uses synthetic data. Without Stripe keys, it offers only bank transfer.
set -euo pipefail
cd "$(dirname "$0")"
NAME=tresen-example
# The build must not see the keys.
pnpm --dir ../.. build
if [ -f ../../tests/contract/.env.stripe ]; then . ../../tests/contract/keys.sh; fi
. ../../tests/contract/paypal-keys.sh
# Google Pay needs HTTPS, so this creates a certificate that only the development server uses.
dev_options=()
shop_origin=http://localhost:3000
if [ "${1:-}" = https ]; then
  dev_options=(--https)
  shop_origin=https://localhost:3000
fi
. ../../tests/contract/shop.sh

trap clean EXIT
echo "Starting WordPress. This takes about a minute."
start_shop "${WOO_VERSION:-11.4.1}"
echo "Open $shop_origin"
# The page needs only the publishable key.
env -u STRIPE_TEST_SECRET_KEY -u PAYPAL_SANDBOX_SECRET NUXT_PUBLIC_TRESEN_STRIPE_KEY="$STRIPE_TEST_PUBLISHABLE_KEY" pnpm dev ${dev_options[@]+"${dev_options[@]}"}

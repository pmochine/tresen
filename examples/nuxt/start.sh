#!/usr/bin/env bash
# Starts the example shop with an empty WordPress in containers. Stop it with Ctrl+C.
# The shop is only for this computer. It uses the test mode of Stripe and synthetic data.
set -euo pipefail
cd "$(dirname "$0")"
NAME=tresen-example
# The build must not see the keys.
pnpm --dir ../.. build
. ../../tests/contract/keys.sh
. ../../tests/contract/shop.sh

trap clean EXIT
echo "Starting WordPress. This takes about a minute."
start_shop "${WOO_VERSION:-11.4.1}"
echo "Open http://localhost:3000"
# The page needs only the publishable key.
env -u STRIPE_TEST_SECRET_KEY NUXT_PUBLIC_TRESEN_STRIPE_KEY="$STRIPE_TEST_PUBLISHABLE_KEY" pnpm dev

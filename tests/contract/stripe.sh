#!/usr/bin/env bash
# Runs the Stripe contract tests against the sandbox of Stripe instead of the fake.
set -euo pipefail
cd "$(dirname "$0")"

if [ ! -f .env.stripe ]; then
  echo "Copy .env.example to .env.stripe and add the keys of a Stripe sandbox." >&2
  exit 1
fi
set -a
. ./.env.stripe
set +a
if [ -z "${STRIPE_TEST_SECRET_KEY:-}" ] || [ -z "${STRIPE_TEST_PUBLISHABLE_KEY:-}" ]; then
  echo "The keys in tests/contract/.env.stripe are empty." >&2
  exit 1
fi
WOO_VERSIONS="${WOO_VERSIONS:-11.4.1}" TEST_FILES=stripe.contract exec bash run.sh

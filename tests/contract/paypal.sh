#!/usr/bin/env bash
# Runs the PayPal contract tests against the sandbox of PayPal.
set -euo pipefail
cd "$(dirname "$0")"
. ./paypal-keys.sh
if [ -z "${PAYPAL_SANDBOX_CLIENT_ID:-}" ]; then
  echo "Create tests/contract/.env.paypal with the values from .env.example." >&2
  exit 1
fi
WOO_VERSIONS="${WOO_VERSIONS:-11.4.1}" TEST_FILES=paypal.contract exec bash run.sh

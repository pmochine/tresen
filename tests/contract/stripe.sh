#!/usr/bin/env bash
# Runs the Stripe contract tests against the sandbox of Stripe instead of the fake.
set -euo pipefail
cd "$(dirname "$0")"
. ./keys.sh
WOO_VERSIONS="${WOO_VERSIONS:-11.4.1}" TEST_FILES=stripe.contract exec bash run.sh

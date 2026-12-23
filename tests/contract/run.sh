#!/usr/bin/env bash
# Runs the contract tests against real WooCommerce versions. The script needs Docker, pnpm and openssl.
set -euo pipefail
cd "$(dirname "$0")"
. ./shop.sh

trap clean EXIT

for version in ${WOO_VERSIONS:-11.3.1 11.4.1}; do
  echo "WooCommerce $version"
  start_shop "$version"
  WOO_VERSION="$version" FIXTURE="$fixture" pnpm --dir ../.. exec vitest run --config tests/contract/vitest.config.ts ${TEST_FILES:-}
done

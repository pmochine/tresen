# Loads the keys of the Stripe sandbox from .env.stripe. Source this file.
KEYS="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/.env.stripe"
if [ ! -f "$KEYS" ]; then
  echo "Copy tests/contract/.env.example to tests/contract/.env.stripe and add the keys of a Stripe sandbox." >&2
  exit 1
fi
set -a
. "$KEYS"
set +a
if [ -z "${STRIPE_TEST_SECRET_KEY:-}" ] || [ -z "${STRIPE_TEST_PUBLISHABLE_KEY:-}" ]; then
  echo "The keys in tests/contract/.env.stripe are empty." >&2
  exit 1
fi

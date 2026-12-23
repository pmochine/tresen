# Loads the keys of a PayPal sandbox app from .env.paypal. Source this file.
PAYPAL_KEYS="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/.env.paypal"
if [ -f "$PAYPAL_KEYS" ]; then
  set -a
  . "$PAYPAL_KEYS"
  set +a
fi

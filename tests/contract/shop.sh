#!/usr/bin/env bash
# Functions that start a disposable shop in containers. It holds synthetic data only.
# Source this file from a script that uses "set -euo pipefail". It needs Docker and openssl.
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

DB_IMAGE='mariadb:11.8.10@sha256:2b25eed044d8a905fc485627cd479a424b44561ae5f5a39b63cc3e89edbb20d8'
WP_IMAGE='wordpress:7.2.0-php8.5-apache@sha256:d010d86f6888f30257e8dc9c296b3337e82f674fd9073ec771f6378514a9bdc6'
CLI_IMAGE='wordpress:cli-3.0.1-php8.5@sha256:dad6b68666e92fc17b28ea4ac87f5385f60c9a5904e79c8f5340e1051145755f'
NAME="${NAME:-tresen-contract}"
CONTENT=/var/www/html/wp-content
STRIPE_VERSION=11.3.0
PAYPAL_VERSION=4.2.3

# Without keys, the tests use a small copy of the Stripe API. Live keys can charge real cards.
export STRIPE_TEST_SECRET_KEY="${STRIPE_TEST_SECRET_KEY:-}" STRIPE_TEST_PUBLISHABLE_KEY="${STRIPE_TEST_PUBLISHABLE_KEY:-}"
case "$STRIPE_TEST_SECRET_KEY" in
  "" | sk_test_* | rk_test_*) ;;
  *) echo "STRIPE_TEST_SECRET_KEY is not a test key." >&2; exit 1 ;;
esac
case "$STRIPE_TEST_PUBLISHABLE_KEY" in
  "" | pk_test_*) ;;
  *) echo "STRIPE_TEST_PUBLISHABLE_KEY is not a test key." >&2; exit 1 ;;
esac

shop_origin="${shop_origin:-http://localhost:3000}"
options=(
  --network "$NAME"
  --volume "$NAME:/var/www/html"
  --volume "$HERE/../../packages/wp/tresen.php:$CONTENT/plugins/tresen/tresen.php:ro"
  --volume "$HERE/../../packages/wp/includes:$CONTENT/plugins/tresen/includes:ro"
  --volume "$HERE/../../packages/wp/languages:$CONTENT/plugins/tresen/languages:ro"
  --volume "$HERE/fixture.php:$CONTENT/mu-plugins/tresen-fixture.php:ro"
  --volume "$HERE/stripe-fake.php:$CONTENT/mu-plugins/tresen-stripe-fake.php:ro"
  --volume "$HERE/setup.php:/fixtures/setup.php:ro"
  --volume "$HERE/php.ini:/usr/local/etc/php/conf.d/zz-contract.ini:ro"
  --env STRIPE_TEST_SECRET_KEY
  --env STRIPE_TEST_PUBLISHABLE_KEY
  --env PAYPAL_SANDBOX_CLIENT_ID
  --env PAYPAL_SANDBOX_SECRET
  --env PAYPAL_SANDBOX_MERCHANT_ID
  --env PAYPAL_SANDBOX_MERCHANT_EMAIL
  --env WORDPRESS_DB_HOST="$NAME-db"
  --env WORDPRESS_DB_NAME=wordpress
  --env WORDPRESS_DB_USER=wordpress
  --env WORDPRESS_DB_PASSWORD=wordpress
  --env WORDPRESS_CONFIG_EXTRA="
    define('TRESEN_ORIGINS', ['$shop_origin']);
    define('TRESEN_RETURN_URL', '$shop_origin/checkout/complete');
    define('DISABLE_WP_CRON', true);"
)

# The Debian image owns the files with user 33.
wp() { docker run --rm --quiet --user 33:33 --env WP_CLI_CACHE_DIR=/tmp/wp-cli "${options[@]}" "$CLI_IMAGE" wp "$@"; }

clean() {
  docker rm --force --volumes "$NAME-db" "$NAME-wp" >/dev/null 2>&1 || true
  docker volume rm "$NAME" >/dev/null 2>&1 || true
  docker network rm "$NAME" >/dev/null 2>&1 || true
}

wait_for() {
  for _ in $(seq 60); do
    if "$@" >/dev/null 2>&1; then return; fi
    sleep 1
  done
  echo "Timed out: $*" >&2
  exit 1
}

# Starts an empty shop on http://localhost:8787 and sets "fixture" to its product IDs as JSON.
start_shop() {
  local version="$1"
  clean
  docker network create "$NAME" >/dev/null
  docker run --detach --quiet --name "$NAME-db" --network "$NAME" --tmpfs /var/lib/mysql \
    --env MARIADB_DATABASE=wordpress --env MARIADB_USER=wordpress --env MARIADB_PASSWORD=wordpress \
    --env MARIADB_RANDOM_ROOT_PASSWORD=yes "$DB_IMAGE" >/dev/null
  wait_for docker exec "$NAME-db" healthcheck.sh --connect --innodb_initialized
  docker run --detach --quiet --name "$NAME-wp" --publish 127.0.0.1:8787:80 "${options[@]}" "$WP_IMAGE" >/dev/null
  wait_for docker exec "$NAME-wp" test -f /var/www/html/wp-config.php
  # Docker creates the parent directories of the mounted files as root.
  docker exec "$NAME-wp" chown www-data:www-data "$CONTENT" "$CONTENT/mu-plugins" "$CONTENT/plugins"

  wp core install --url=http://localhost:8787 --title=Contract --admin_user=admin \
    --admin_password="$(openssl rand -hex 16)" --admin_email=admin@example.com --skip-email
  wp plugin install woocommerce --version="$version" --activate
  # After the activation of WooCommerce, the first "plugin" command ends without doing anything.
  wp plugin list >/dev/null
  wp plugin install woocommerce-gateway-stripe --version="$STRIPE_VERSION" --activate
  wp plugin is-active woocommerce-gateway-stripe
  wp plugin activate tresen
  # There is no copy of the PayPal API, so the plugin runs only with the keys of a sandbox app.
  if [ -n "${PAYPAL_SANDBOX_CLIENT_ID:-}" ]; then
    wp plugin install woocommerce-paypal-payments --version="$PAYPAL_VERSION" --activate
  fi
  wp rewrite structure '/%postname%/'
  fixture="$(wp eval-file /fixtures/setup.php | sed -n 's/^FIXTURE //p')"
}

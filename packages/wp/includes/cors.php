<?php

declare(strict_types=1);

namespace Tresen;

/**
 * WooCommerce answers preflights, sends "Vary: Origin" and exposes the Cart-Token
 * header itself. It accepts every origin with a valid cart token, but a new guest has
 * no token yet. So the shop origins must be on the WordPress list.
 *
 * @param list<string> $origins
 */
function register_cors(array $origins): void
{
    if ($origins === []) {
        return;
    }
    add_filter(
        'allowed_http_origins',
        static fn(array $allowed): array => array_values(array_unique([...$allowed, ...$origins])),
    );
}

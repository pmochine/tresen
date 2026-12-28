<?php

declare(strict_types=1);

// Answers like the Stripe API, so the real gateway plugin runs without a Stripe account.
// It knows only what the contract tests need. Never install this file on a real site.

add_filter('pre_http_request', static function (mixed $response, array $arguments, string $url): mixed {
    $prefix = 'https://api.stripe.com/v1/';
    if (!str_starts_with($url, $prefix) || get_option('tresen_fixture_stripe') !== 'fake') {
        return $response;
    }
    $path = strtok(substr($url, strlen($prefix)), '?');
    $body = is_array($arguments['body'] ?? null) ? $arguments['body'] : [];
    [$status, $answer] = tresen_fake_stripe($arguments['method'] ?? 'GET', $path, $body);
    // Reports other money than the order asked for, in every payment and charge.
    $answer = tresen_fake_misreport($answer, (array) get_option('tresen_fixture_misreport', []));
    if (str_contains($url, 'expand[]=payment_method') && is_string($answer['payment_method'] ?? null)) {
        $answer['payment_method'] = ['id' => $answer['payment_method'], 'object' => 'payment_method', 'type' => 'card', 'card' => tresen_fake_card(), 'customer' => null];
    }
    return [
        'headers' => [], 'cookies' => [], 'filename' => null,
        'response' => ['code' => $status, 'message' => ''],
        'body' => wp_json_encode($answer),
    ];
}, 10, 3);

// WordPress skips this action if a filter answers the request.
add_filter('pre_http_request', static function (mixed $response, array $arguments, string $url): mixed {
    if (str_starts_with($url, 'https://api.stripe.com/') && $response !== false) {
        do_action('http_api_debug', $response, 'response', 'Fake', $arguments, $url);
    }
    return $response;
}, 30, 3);

/** @return array{int, array<string, mixed>} */
function tresen_fake_stripe(string $method, string $path, array $body): array
{
    $intents = get_option('tresen_fixture_intents', []);
    $parts = explode('/', $path);
    $id = $parts[1] ?? '';

    if ($method === 'GET' && $path === 'payment_intents') {
        return [200, ['object' => 'list', 'data' => array_reverse(array_values($intents)), 'has_more' => false]];
    }
    if ($parts[0] === 'payment_intents') {
        if ($method === 'POST' && $id === '') {
            $id = 'pi_' . wp_generate_password(16, false);
            $intents[$id] = [
                'id' => $id, 'object' => 'payment_intent', 'client_secret' => "{$id}_secret_fake", 'status' => 'requires_confirmation',
                'amount' => (int) $body['amount'], 'currency' => $body['currency'], 'metadata' => $body['metadata'] ?? [],
                'customer' => $body['customer'] ?? null, 'payment_method' => $body['payment_method'], 'payment_method_types' => ['card'],
                'capture_method' => $body['capture_method'] ?? 'automatic', 'last_payment_error' => null, 'next_action' => null, 'latest_charge' => null, 'livemode' => false,
            ];
        }
        if (!isset($intents[$id])) {
            return [404, ['error' => ['type' => 'invalid_request_error', 'code' => 'resource_missing', 'message' => 'No such payment_intent']]];
        }
        $intent = $intents[$id];
        $error = null;
        if ($method === 'POST' && ($parts[2] ?? '') === 'cancel') {
            if (in_array($intent['status'], ['succeeded', 'canceled'], true)) {
                return [400, ['error' => ['type' => 'invalid_request_error', 'code' => 'payment_intent_unexpected_state', 'message' => 'Not possible']]];
            }
            $intent['status'] = 'canceled';
        } elseif ($method === 'POST') {
            $intent['payment_method'] = $body['payment_method'] ?? $intent['payment_method'];
            $intent['amount'] = (int) ($body['amount'] ?? $intent['amount']);
            $intent = match ($intent['payment_method']) {
                'pm_card_threeDSecure2Required' => [...$intent, 'status' => 'requires_action', 'next_action' => ['type' => 'use_stripe_sdk']],
                'pm_card_visa_chargeDeclined' => [...$intent, 'status' => 'requires_payment_method'],
                default => [...$intent, 'status' => $intent['capture_method'] === 'manual' ? 'requires_capture' : 'succeeded', 'latest_charge' => "ch_{$id}"],
            };
            if ($intent['status'] === 'requires_payment_method') {
                $error = ['type' => 'card_error', 'code' => 'card_declined', 'decline_code' => 'generic_decline', 'message' => 'Your card was declined.', 'payment_intent' => $intent];
            }
        }
        $intents[$id] = $intent;
        update_option('tresen_fixture_intents', $intents, false);
        return $error ? [402, ['error' => $error]] : [200, $intent];
    }
    if ($method === 'POST' && $path === 'refunds') {
        // The payment itself stays "succeeded". Only its charge names the refund.
        $id = substr($body['charge'], 3);
        // Another refund for the same payment is an error, also if Stripe refuses it.
        $intents[$id]['refund_attempts'] = ($intents[$id]['refund_attempts'] ?? 0) + 1;
        update_option('tresen_fixture_intents', $intents, false);
        $refunded = $intents[$id]['refunded'] ?? 0;
        $amount = (int) ($body['amount'] ?? $intents[$id]['amount'] - $refunded);
        if ($amount > $intents[$id]['amount'] - $refunded) {
            return [400, ['error' => ['type' => 'invalid_request_error', 'code' => 'charge_already_refunded', 'message' => 'Not possible']]];
        }
        $intents[$id] = [...$intents[$id], 'refunded' => $refunded + $amount, 'refunds' => ($intents[$id]['refunds'] ?? 0) + 1];
        update_option('tresen_fixture_intents', $intents, false);
        return [200, ['id' => 're_' . wp_generate_password(16, false), 'object' => 'refund', 'status' => 'succeeded', 'amount' => $amount, 'currency' => $intents[$id]['currency'], 'charge' => $body['charge']]];
    }
    if ($parts[0] === 'charges') {
        $intent = $intents[substr($id, 3)];
        $refunded = $intent['refunded'] ?? 0;
        return [200, [
            'id' => $id, 'object' => 'charge', 'status' => 'succeeded', 'captured' => $intent['status'] === 'succeeded', 'paid' => true, 'refunded' => $refunded === $intent['amount'], 'disputed' => false,
            'amount' => $intent['amount'], 'amount_captured' => $intent['amount'], 'amount_refunded' => $refunded, 'currency' => $intent['currency'],
            'payment_intent' => $intent['id'], 'payment_method' => $intent['payment_method'], 'balance_transaction' => null, 'metadata' => $intent['metadata'],
            'outcome' => ['type' => 'authorized', 'risk_level' => 'normal'],
            'payment_method_details' => ['type' => 'card', 'card' => tresen_fake_card()],
        ]];
    }
    if ($parts[0] === 'payment_methods' && $id !== '') {
        return [200, ['id' => $id, 'object' => 'payment_method', 'type' => 'card', 'card' => tresen_fake_card(), 'customer' => null]];
    }
    if ($parts[0] === 'customers') {
        return [200, ['id' => $id ?: 'cus_' . wp_generate_password(14, false), 'object' => 'customer']];
    }
    if ($parts[0] === 'account') {
        return [200, ['id' => 'acct_fake', 'object' => 'account', 'country' => 'DE', 'default_currency' => 'eur', 'charges_enabled' => true, 'capabilities' => ['card_payments' => 'active']]];
    }
    return [200, ['object' => 'list', 'data' => [], 'has_more' => false]];
}

/** @param array<string, int|string> $money Fields "amount" and "currency". */
function tresen_fake_misreport(array $answer, array $money): array
{
    if (in_array($answer['object'] ?? null, ['payment_intent', 'charge'], true)) {
        $answer = [...$answer, ...$money];
        return isset($money['amount'], $answer['amount_captured']) ? [...$answer, 'amount_captured' => $money['amount']] : $answer;
    }
    return is_array($answer['data'] ?? null)
        ? [...$answer, 'data' => array_map(static fn(array $item): array => tresen_fake_misreport($item, $money), $answer['data'])]
        : $answer;
}

function tresen_fake_card(): array
{
    return ['brand' => 'visa', 'last4' => '4242', 'exp_month' => 12, 'exp_year' => 2034, 'funding' => 'credit', 'fingerprint' => 'fake', 'networks' => ['available' => ['visa'], 'preferred' => null]];
}

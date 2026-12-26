<?php

declare(strict_types=1);

// Runs once with "wp eval-file". It prints the product IDs as JSON.

$options = [
    'woocommerce_store_address' => 'Street 1', 'woocommerce_store_city' => 'Town', 'woocommerce_store_postcode' => '12345',
    'woocommerce_default_country' => 'DE:DE-BE', 'woocommerce_currency' => 'EUR', 'woocommerce_price_num_decimals' => '2',
    'woocommerce_coming_soon' => 'no', 'woocommerce_enable_guest_checkout' => 'yes',
    'woocommerce_calc_taxes' => 'yes', 'woocommerce_prices_include_tax' => 'yes', 'woocommerce_tax_display_shop' => 'incl', 'woocommerce_tax_based_on' => 'shipping',
    'woocommerce_bacs_settings' => ['enabled' => 'yes', 'title' => 'Bank transfer'],
];
foreach ($options as $name => $value) {
    update_option($name, $value);
}
// With real test keys, the same tests run against the sandbox of Stripe.
$secret = getenv('STRIPE_TEST_SECRET_KEY') ?: '';
update_option('tresen_fixture_stripe', $secret === '' ? 'fake' : 'sandbox');
update_option('woocommerce_stripe_settings', [
    ...(array) get_option('woocommerce_stripe_settings', []),
    'enabled' => 'yes', 'testmode' => 'yes', 'capture' => 'yes', 'title' => 'Card',
    'test_publishable_key' => $secret === '' ? 'pk_test_fake' : getenv('STRIPE_TEST_PUBLISHABLE_KEY'),
    'test_secret_key' => $secret === '' ? 'sk_test_fake' : $secret,
    'upe_checkout_experience_accepted_payments' => ['card'], 'pmc_enabled' => 'no',
]);
if (getenv('PAYPAL_SANDBOX_CLIENT_ID')) {
    update_option('woocommerce-ppcp-data-common', [
        'use_sandbox' => true, 'use_manual_connection' => true, 'sandbox_merchant' => true, 'merchant_country' => 'DE', 'seller_type' => 'business',
        'merchant_id' => getenv('PAYPAL_SANDBOX_MERCHANT_ID'), 'merchant_email' => getenv('PAYPAL_SANDBOX_MERCHANT_EMAIL'),
        'client_id' => getenv('PAYPAL_SANDBOX_CLIENT_ID'), 'client_secret' => getenv('PAYPAL_SANDBOX_SECRET'),
    ]);
    update_option('woocommerce-ppcp-data-onboarding', ['completed' => true, 'setup_done' => true, 'gateways_synced' => true, 'gateways_refreshed' => true]);
    update_option('woocommerce_ppcp-gateway_settings', ['enabled' => 'yes', 'title' => 'PayPal']);
}
WC_Install::create_pages();
WC_Tax::_insert_tax_rate([
    'tax_rate_country' => 'DE', 'tax_rate_state' => '', 'tax_rate' => '19.0000', 'tax_rate_name' => 'VAT',
    'tax_rate_priority' => 1, 'tax_rate_compound' => 0, 'tax_rate_shipping' => 1, 'tax_rate_order' => 0, 'tax_rate_class' => '',
]);

$zone = new WC_Shipping_Zone();
$zone->set_zone_name('Germany');
$zone->add_location('DE', 'country');
$zone->save();
foreach (['Standard' => '5.00', 'Express' => '12.00'] as $title => $cost) {
    $instance = $zone->add_shipping_method('flat_rate');
    update_option("woocommerce_flat_rate_{$instance}_settings", ['title' => $title, 'cost' => $cost, 'tax_status' => 'taxable']);
}

$product = static function (string $name, bool $virtual, ?int $stock = null): int {
    $product = new WC_Product_Simple();
    $product->set_name($name);
    $product->set_regular_price('11.90');
    $product->set_virtual($virtual);
    if ($stock !== null) {
        $product->set_manage_stock(true);
        $product->set_stock_quantity($stock);
    }
    return $product->save();
};
$coupon = static function (string $code, string $amount): void {
    $coupon = new WC_Coupon();
    $coupon->set_code($code);
    $coupon->set_discount_type('percent');
    $coupon->set_amount($amount);
    $coupon->save();
};
$coupon('spring', '10');
$coupon('free', '100');

echo 'FIXTURE ' . wp_json_encode([
    'tea' => $product('Tea', false), 'voucher' => $product('Voucher', true), 'changing' => $product('Changing price', false),
    'last' => $product('Last piece', false, 1),
]), "\n";

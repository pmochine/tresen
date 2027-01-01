<?php

declare(strict_types=1);

return [
    'domain' => 'tresen',
    'language' => 'de_DE',
    'messages' => [
        'Connects your own shop front end to the WooCommerce checkout. Brings customers back to your shop after they pay and prevents duplicate orders.' => 'Verbindet einen eigenen Onlineshop mit der Kasse von WooCommerce. Bringt Kunden nach der Zahlung zurück in den Shop und verhindert doppelte Bestellungen.',
        'Tresen needs PHP 8.2 or newer.' => 'Tresen braucht PHP 8.2 oder neuer.',
        'Tresen: an old copy still runs from wp-content/mu-plugins. Delete tresen.php and the directory tresen there. Until then, this version does nothing.' => 'Tresen: In wp-content/mu-plugins läuft noch eine alte Kopie. Dort müssen tresen.php und der Ordner tresen gelöscht werden. Bis dahin tut diese Version nichts.',
        'Tresen needs WooCommerce %s or newer. The checkout stays closed until you install it.' => 'Tresen braucht WooCommerce %s oder neuer. Bis zur Installation bleibt die Kasse geschlossen.',
        'TRESEN_ORIGINS must be an array of exact origins, for example [\'https://shop.example\']. Your shop cannot start a cart and customers stay on the WordPress page after a payment until you correct it.' => 'TRESEN_ORIGINS muss eine Liste mit den genauen Adressen des Shops sein, zum Beispiel [\'https://shop.example\']. Bis zur Korrektur kann der Shop keinen Warenkorb anlegen, und Kunden bleiben nach der Zahlung auf der WordPress-Seite.',
        'TRESEN_RETURN_URL must be a full HTTPS address without a fragment, for example \'https://shop.example/checkout/complete\'. Customers stay on the WordPress page after a payment until you correct it.' => 'TRESEN_RETURN_URL muss eine vollständige HTTPS-Adresse ohne #-Teil sein, zum Beispiel \'https://shop.example/checkout/complete\'. Bis zur Korrektur bleiben Kunden nach der Zahlung auf der WordPress-Seite.',
        'Status' => 'Status',
        '%1$s, Tresen needs %2$s or newer' => '%1$s, Tresen braucht %2$s oder neuer',
        'not active' => 'nicht aktiv',
        'Shop addresses' => 'Adressen des Shops',
        'TRESEN_ORIGINS is missing or wrong' => 'TRESEN_ORIGINS fehlt oder ist falsch',
        'Confirmation page' => 'Bestätigungsseite',
        'TRESEN_RETURN_URL is missing or wrong' => 'TRESEN_RETURN_URL fehlt oder ist falsch',
        'Last order through Tresen' => 'Letzte Bestellung über Tresen',
        'none yet' => 'noch keine',
        'no date' => 'ohne Datum',
        'WordPress is ready for orders from your shop.' => 'WordPress ist bereit für Bestellungen aus dem Shop.',
        'Your shop cannot use the whole checkout yet. Correct the lines with ✗.' => 'Der Shop kann die Kasse noch nicht vollständig nutzen. Die Zeilen mit ✗ müssen korrigiert werden.',
        'Tresen: %1$s reports %2$s, but this order asks for %3$s. Check the payment at %1$s. To accept the order, change its status to "Processing".' => 'Tresen: %1$s meldet %2$s, diese Bestellung verlangt aber %3$s. Bitte die Zahlung bei %1$s prüfen. Um die Bestellung anzunehmen, den Status auf „In Bearbeitung“ ändern.',
        'an unknown amount' => 'einen unbekannten Betrag',
        'The money is only reserved, and this step captures the order total.' => 'Das Geld ist nur reserviert, und dieser Schritt bucht den Betrag der Bestellung ab.',
    ],
];

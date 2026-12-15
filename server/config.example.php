<?php
// Vorlage. Kopie als config.php EINE EBENE UEBER dem Webroot ablegen (auf Strato: Hauptverzeichnis,
// neben dem Ordner, auf den die Domain zeigt). config.php ist gitignored: Zugangsdaten nie ins Repo.
return [
    'host' => 'rdbms.strato.de',
    'name' => 'DB_NAME',
    'user' => 'DB_USER',
    'pass' => 'DB_PASSWORT',
    // Schluessel zum Hashen von IP-Adressen fuer das Rate-Limit (optional, sonst wird 'pass' genutzt).
    'ip_salt' => 'LANGER_ZUFALLSWERT',
    // Optional: Herkuenfte, die die API aus dem Browser nutzen duerfen (CORS). Standard siehe unten.
    'cors_origins' => ['https://thomasthiessenhusen.github.io', 'http://localhost:8081'],
    // Optional: Basis-URL fuer Einladungslinks und Ziel des Knopfs "Im Browser oeffnen" (Landingpage g.php).
    'public_base_url' => 'https://mein-naechster-urlaub.de',
    'web_app_url' => 'https://thomasthiessenhusen.github.io/doppelkopf-schreiber/',
];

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
    // Nur fuer den Hosting-Spike (spike.php), wird mit Task 6 entfernt.
    'spike_secret' => 'LANGER_ZUFALLSWERT',
];

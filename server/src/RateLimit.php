<?php
declare(strict_types=1);

/**
 * Anfragen pro IP und Minute. Die IP wird nur als HMAC gespeichert (Schluessel aus config.php),
 * alte Zaehler werden nebenbei entfernt.
 */
final class RateLimit
{
    /** Alle Handys an einem Tisch teilen sich oft eine IP (WLAN): 10 Geraete x Polling alle 5 s = 120/min. */
    public const PER_MINUTE = 300;

    public static function check(string $ip): void
    {
        $pdo = Db::pdo();
        $minute = intdiv(time(), 60);
        $ipHash = hash_hmac('sha256', self::bucket($ip), Db::ipHashKey());
        $pdo->prepare(
            'INSERT INTO rate_limit (ip_hash, minute, hits) VALUES (?, ?, 1)
             ON DUPLICATE KEY UPDATE hits = hits + 1'
        )->execute([$ipHash, $minute]);
        $st = $pdo->prepare('SELECT hits FROM rate_limit WHERE ip_hash = ? AND minute = ?');
        $st->execute([$ipHash, $minute]);
        $hits = (int) $st->fetchColumn();

        if (random_int(1, 100) === 1) {
            // 2 Stunden aufheben: die Stundenzaehler von checkCreate liegen in derselben Tabelle.
            $pdo->prepare('DELETE FROM rate_limit WHERE minute < ?')->execute([$minute - 120]);
        }
        if ($hits > self::PER_MINUTE) {
            throw new HttpError(429, 'rate_limited');
        }
    }

    /**
     * Gruppe anlegen ist ohne Schluessel moeglich: eigenes, viel engeres Limit je IP und Stunde
     * (config create_per_hour, Standard 60), damit niemand den Speicher mit Gruppen fuellt.
     */
    public static function checkCreate(string $ip): void
    {
        $limit = Db::setting('create_per_hour', 60);
        $limit = is_int($limit) && $limit > 0 ? $limit : 60;
        $pdo = Db::pdo();
        $hourStart = intdiv(time(), 3600) * 60; // in Minuten, damit die Aufraeumregel passt
        $ipHash = hash_hmac('sha256', 'create|' . self::bucket($ip), Db::ipHashKey());
        $pdo->prepare(
            'INSERT INTO rate_limit (ip_hash, minute, hits) VALUES (?, ?, 1)
             ON DUPLICATE KEY UPDATE hits = hits + 1'
        )->execute([$ipHash, $hourStart]);
        $st = $pdo->prepare('SELECT hits FROM rate_limit WHERE ip_hash = ? AND minute = ?');
        $st->execute([$ipHash, $hourStart]);
        if ((int) $st->fetchColumn() > $limit) {
            throw new HttpError(429, 'rate_limited');
        }
    }

    /** IPv4 einzeln, IPv6 nach /64-Praefix: ein Anschluss hat meist ein ganzes /64 und koennte sonst rotieren. */
    private static function bucket(string $ip): string
    {
        // Ohne @: der Fehler-Handler des Routers macht jede Warnung zu einer Exception.
        $bin = filter_var($ip, FILTER_VALIDATE_IP) === false ? false : inet_pton($ip);
        if ($bin === false) {
            return $ip;
        }
        if (strlen($bin) === 16) {
            // IPv4-gemappte IPv6-Adresse (::ffff:a.b.c.d) wie IPv4 behandeln
            if (str_starts_with($bin, str_repeat("\0", 10) . "\xff\xff")) {
                return 'v4:' . bin2hex(substr($bin, 12));
            }
            return 'v6:' . bin2hex(substr($bin, 0, 8));
        }
        return 'v4:' . bin2hex($bin);
    }
}

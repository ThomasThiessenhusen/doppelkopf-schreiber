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
        $ipHash = hash_hmac('sha256', $ip, Db::ipHashKey());
        $pdo->prepare(
            'INSERT INTO rate_limit (ip_hash, minute, hits) VALUES (?, ?, 1)
             ON DUPLICATE KEY UPDATE hits = hits + 1'
        )->execute([$ipHash, $minute]);
        $st = $pdo->prepare('SELECT hits FROM rate_limit WHERE ip_hash = ? AND minute = ?');
        $st->execute([$ipHash, $minute]);
        $hits = (int) $st->fetchColumn();

        if (random_int(1, 100) === 1) {
            $pdo->prepare('DELETE FROM rate_limit WHERE minute < ?')->execute([$minute - 5]);
        }
        if ($hits > self::PER_MINUTE) {
            throw new HttpError(429, 'rate_limited');
        }
    }
}

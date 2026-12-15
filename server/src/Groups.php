<?php
declare(strict_types=1);

/** Gruppen: anlegen und per Schluessel aufloesen. Schluessel und Admin-Token nur als SHA-256 gespeichert. */
final class Groups
{
    /**
     * Legt eine Gruppe an und wendet die Anfangs-Aenderungen an (eine Transaktion).
     *
     * @param mixed $initial Body-Feld `initial` (wird geprueft)
     * @return array{groupKey:string,adminToken:string,seq:int}
     */
    public static function create(string $name, string $deviceName, mixed $initial): array
    {
        $name = trim($name);
        if ($name === '' || self::len($name) > 100 || trim($deviceName) === '' || self::len($deviceName) > 40) {
            throw new HttpError(400, 'invalid_request');
        }
        $changes = Changes::validateAll($initial);

        $key = bin2hex(random_bytes(16));
        $admin = bin2hex(random_bytes(16));
        $pdo = Db::pdo();
        $pdo->beginTransaction();
        try {
            $pdo->prepare('INSERT INTO `groups` (key_hash, admin_hash, name, last_seq, created_at)
                           VALUES (?, ?, ?, 0, UTC_TIMESTAMP())')
                ->execute([hash('sha256', $key), hash('sha256', $admin), $name]);
            $groupId = (int) $pdo->lastInsertId();
            $result = Changes::applyInTransaction($pdo, $groupId, $changes);
            $pdo->commit();
        } catch (Throwable $e) {
            $pdo->rollBack();
            throw $e;
        }
        return ['groupKey' => $key, 'adminToken' => $admin, 'seq' => $result['seq']];
    }

    /**
     * Gruppe zum Schluessel. 404 wenn unbekannt oder falsches Format, 410 wenn geloescht.
     *
     * @return array{id:int,name:string,admin_hash:string,last_seq:int}
     */
    public static function resolve(string $key): array
    {
        if (preg_match('/^[0-9a-f]{32}$/', $key) !== 1) {
            throw new HttpError(404, 'not_found');
        }
        $st = Db::pdo()->prepare('SELECT id, name, admin_hash, last_seq, deleted_at FROM `groups` WHERE key_hash = ?');
        $st->execute([hash('sha256', $key)]);
        $row = $st->fetch();
        if ($row === false) {
            throw new HttpError(404, 'not_found');
        }
        if ($row['deleted_at'] !== null) {
            throw new HttpError(410, 'gone');
        }
        return [
            'id' => (int) $row['id'],
            'name' => (string) $row['name'],
            'admin_hash' => (string) $row['admin_hash'],
            'last_seq' => (int) $row['last_seq'],
        ];
    }

    private static function len(string $s): int
    {
        return function_exists('mb_strlen') ? mb_strlen($s, 'UTF-8') : strlen($s);
    }
}

<?php
declare(strict_types=1);

/** Gruppen: anlegen und per Schluessel aufloesen. Schluessel und Admin-Token nur als SHA-256 gespeichert. */
final class Groups
{
    /**
     * Legt eine Gruppe mit vom Client erzeugtem Schluessel und Admin-Token an und wendet die
     * Anfangs-Aenderungen an (eine Transaktion). Wiederholbar: gibt es den Schluessel schon mit
     * demselben Admin-Token, kommt dieselbe Antwort (Anfangsdaten nicht erneut); mit anderem
     * Token 409 key_taken, geloescht 410.
     *
     * @param mixed $initial Body-Feld `initial` (wird geprueft)
     * @return array{groupKey:string,adminToken:string,seq:int}
     */
    public static function create(string $key, string $admin, string $name, string $deviceName, mixed $initial): array
    {
        $name = trim($name);
        if (!self::isKey($key) || !self::isKey($admin) || $key === $admin
            || $name === '' || self::len($name) > 100 || trim($deviceName) === '' || self::len($deviceName) > 40) {
            throw new HttpError(400, 'invalid_request');
        }
        $changes = Changes::validateAll($initial);

        $existing = self::existing($key, $admin);
        if ($existing !== null) {
            return $existing;
        }
        $pdo = Db::pdo();
        $pdo->beginTransaction();
        try {
            $pdo->prepare('INSERT INTO `groups` (key_hash, admin_hash, name, last_seq, created_at)
                           VALUES (?, ?, ?, 0, UTC_TIMESTAMP())')
                ->execute([hash('sha256', $key), hash('sha256', $admin), $name]);
            $groupId = (int) $pdo->lastInsertId();
            $result = Changes::applyInTransaction($pdo, $groupId, $changes);
            $pdo->commit();
        } catch (PDOException $e) {
            $pdo->rollBack();
            // Gleichzeitige Wiederholung hat die Gruppe eben angelegt: wie eine Wiederholung behandeln.
            if ($e->getCode() === '23000') {
                return self::existing($key, $admin) ?? throw new HttpError(409, 'key_taken');
            }
            throw $e;
        } catch (Throwable $e) {
            $pdo->rollBack();
            throw $e;
        }
        return ['groupKey' => $key, 'adminToken' => $admin, 'seq' => $result['seq']];
    }

    /** @return array{groupKey:string,adminToken:string,seq:int}|null Antwort fuer eine Wiederholung, null wenn frei */
    private static function existing(string $key, string $admin): ?array
    {
        $st = Db::pdo()->prepare('SELECT admin_hash, last_seq, deleted_at FROM `groups` WHERE key_hash = ?');
        $st->execute([hash('sha256', $key)]);
        $row = $st->fetch();
        if ($row === false) {
            return null;
        }
        if (!hash_equals((string) $row['admin_hash'], hash('sha256', $admin))) {
            throw new HttpError(409, 'key_taken');
        }
        if ($row['deleted_at'] !== null) {
            throw new HttpError(410, 'gone');
        }
        return ['groupKey' => $key, 'adminToken' => $admin, 'seq' => (int) $row['last_seq']];
    }

    private static function isKey(string $s): bool
    {
        return preg_match('/^[0-9a-f]{32}$/', $s) === 1;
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

    /** 403, wenn der Admin-Token fehlt oder nicht passt (Vergleich in konstanter Zeit). */
    public static function requireAdmin(array $group, ?string $token): void
    {
        if ($token === null || $token === '' || !hash_equals($group['admin_hash'], hash('sha256', $token))) {
            throw new HttpError(403, 'forbidden');
        }
    }

    /** Markiert die Gruppe als geloescht (danach 410) und entfernt alle Inhalte (Namen, Payloads, Geraetenamen). */
    public static function delete(int $groupId): void
    {
        $pdo = Db::pdo();
        $pdo->beginTransaction();
        try {
            $pdo->prepare("UPDATE `groups` SET deleted_at = UTC_TIMESTAMP(), name = '' WHERE id = ?")->execute([$groupId]);
            $pdo->prepare('UPDATE entities SET payload = NULL WHERE group_id = ?')->execute([$groupId]);
            $pdo->prepare("UPDATE changes SET payload = NULL, device_name = '' WHERE group_id = ?")->execute([$groupId]);
            $pdo->prepare('DELETE FROM rejected WHERE group_id = ?')->execute([$groupId]);
            $pdo->commit();
        } catch (Throwable $e) {
            $pdo->rollBack();
            throw $e;
        }
    }

    /**
     * Ersetzt den Gruppenschluessel durch den vom Client erzeugten neuen; der alte liefert danach 404,
     * die Daten bleiben. Wiederholbar: ist der alte Schluessel schon ersetzt und gehoert der neue
     * zu einer Gruppe mit diesem Admin-Token, ist das Erfolg. Sonst 404 (verraet nichts).
     */
    public static function rotate(string $oldKey, string $newKey, ?string $token): string
    {
        if (!self::isKey($newKey) || $newKey === $oldKey) {
            throw new HttpError(400, 'invalid_request');
        }
        try {
            $group = self::resolve($oldKey);
        } catch (HttpError $e) {
            if ($e->status !== 404) {
                throw $e;
            }
            $done = self::resolve($newKey); // 404/410, wenn es keine Wiederholung ist
            if ($token === null || !hash_equals($done['admin_hash'], hash('sha256', $token))) {
                throw new HttpError(404, 'not_found');
            }
            return $newKey;
        }
        self::requireAdmin($group, $token);
        try {
            Db::pdo()->prepare('UPDATE `groups` SET key_hash = ? WHERE id = ?')
                ->execute([hash('sha256', $newKey), $group['id']]);
        } catch (PDOException $e) {
            if ($e->getCode() === '23000') {
                throw new HttpError(409, 'key_taken');
            }
            throw $e;
        }
        return $newKey;
    }

    private static function len(string $s): int
    {
        return function_exists('mb_strlen') ? mb_strlen($s, 'UTF-8') : strlen($s);
    }
}

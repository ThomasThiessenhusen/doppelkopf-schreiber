<?php
declare(strict_types=1);

/**
 * Aenderungen einer Gruppe: anwenden (Server-Reihenfolge per groups.last_seq) und lesen.
 * Die Gruppenzeile wird mit FOR UPDATE gesperrt; damit sind alle Schreiber einer Gruppe serialisiert
 * und seq ist lueckenlos.
 */
final class Changes
{
    private const KINDS = ['group', 'sheet', 'game', 'player'];

    /** Limits (Testgroessenordnung laut Spec). */
    public const MAX_CHANGES_PER_REQUEST = 20;
    public const MAX_SHEETS_PER_GROUP = 50;
    public const MAX_GAMES_PER_SHEET = 100;
    /** Alle Entitaeten einer Gruppe inkl. Tombstones: begrenzt Wachstum durch Anlegen und Loeschen im Kreis. */
    public const MAX_ENTITIES_PER_GROUP = 6000;
    /** Eintraege im Aenderungsprotokoll je Gruppe (= last_seq, da seq lueckenlos). */
    public const MAX_LOG_ROWS_PER_GROUP = 20000;
    /** JSON-Groesse eines Payloads in Bytes. */
    public const MAX_PAYLOAD_BYTES = 16384;
    /** Hoechstens so viele Aenderungen je Pull (Seiten mit hasMore). */
    public const MAX_PULL = 500;

    /**
     * @param mixed $changes Body-Feld `changes` (wird geprueft)
     * @return array{seq:int,results:list<array<string,mixed>>}
     */
    public static function push(int $groupId, mixed $changes): array
    {
        if (is_array($changes) && count($changes) > self::MAX_CHANGES_PER_REQUEST) {
            throw new HttpError(413, 'limit_exceeded');
        }
        $valid = self::validateAll($changes);
        $pdo = Db::pdo();
        $pdo->beginTransaction();
        try {
            $result = self::applyInTransaction($pdo, $groupId, $valid);
            $pdo->commit();
        } catch (Throwable $e) {
            $pdo->rollBack();
            throw $e;
        }
        return $result;
    }

    /**
     * Wendet gepruefte Aenderungen an. Muss innerhalb einer offenen Transaktion laufen.
     *
     * @param list<array<string,mixed>> $changes Ergebnis von validateAll()
     * @return array{seq:int,results:list<array<string,mixed>>}
     */
    public static function applyInTransaction(PDO $pdo, int $groupId, array $changes): array
    {
        // Unter der Sperre erneut pruefen: eine Loeschung zwischen resolve() und hier darf keine Daten mehr annehmen.
        $st = $pdo->prepare('SELECT last_seq, deleted_at FROM `groups` WHERE id = ? FOR UPDATE');
        $st->execute([$groupId]);
        $group = $st->fetch();
        $st->closeCursor();
        if ($group === false) {
            throw new HttpError(404, 'not_found');
        }
        if ($group['deleted_at'] !== null) {
            throw new HttpError(410, 'gone');
        }
        $lastSeq = (int) $group['last_seq'];

        $findDup = $pdo->prepare('SELECT seq, version FROM changes WHERE group_id = ? AND client_change_id = ?');
        $findEntity = $pdo->prepare(
            'SELECT version, deleted, sheet_id FROM entities WHERE group_id = ? AND kind = ? AND entity_id = ? FOR UPDATE'
        );
        $countEntities = $pdo->prepare('SELECT COUNT(*) FROM entities WHERE group_id = ?');
        $insertEntity = $pdo->prepare(
            'INSERT INTO entities (group_id, kind, entity_id, sheet_id, version, deleted, payload, first_seq, last_seq)
             VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?)'
        );
        $updateEntity = $pdo->prepare(
            'UPDATE entities SET sheet_id = ?, version = ?, deleted = ?, payload = ?, last_seq = ?
             WHERE group_id = ? AND kind = ? AND entity_id = ?'
        );
        $insertChange = $pdo->prepare(
            'INSERT INTO changes (group_id, seq, client_change_id, kind, entity_id, sheet_id, version, deleted, payload, device_name, at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP())'
        );
        $findRejected = $pdo->prepare(
            'SELECT status, current_game_number FROM rejected WHERE group_id = ? AND client_change_id = ?'
        );
        $insertRejected = $pdo->prepare(
            'INSERT INTO rejected (group_id, client_change_id, status, current_game_number, at)
             VALUES (?, ?, ?, ?, UTC_TIMESTAMP())'
        );
        $countSheets = $pdo->prepare(
            "SELECT COUNT(*) FROM entities WHERE group_id = ? AND kind = 'sheet' AND deleted = 0"
        );
        $countGames = $pdo->prepare(
            "SELECT COUNT(*) FROM entities WHERE group_id = ? AND kind = 'game' AND sheet_id = ? AND deleted = 0"
        );

        $results = [];
        foreach ($changes as $index => $c) {
            $findDup->execute([$groupId, $c['clientChangeId']]);
            $dup = $findDup->fetch();
            $findDup->closeCursor();
            if ($dup !== false) {
                $results[] = self::result($c, 'duplicate', (int) $dup['seq'], (int) $dup['version']);
                continue;
            }
            // Frueher abgelehnt (number_taken): dasselbe Ergebnis wieder, ohne etwas anzulegen.
            $findRejected->execute([$groupId, $c['clientChangeId']]);
            $rej = $findRejected->fetch();
            $findRejected->closeCursor();
            if ($rej !== false) {
                $results[] = self::result($c, (string) $rej['status'], null, null, (int) $rej['current_game_number']);
                continue;
            }

            $findEntity->execute([$groupId, $c['kind'], $c['entityId']]);
            $current = $findEntity->fetch();
            $findEntity->closeCursor();
            $currentVersion = $current === false ? 0 : (int) $current['version'];
            // Wird die Entitaet durch diese Aenderung (wieder) lebendig bzw. wechselt ein Spiel den Bogen?
            $wasLive = $current !== false && !(bool) $current['deleted'];
            $becomesLive = !$c['deleted'] && (!$wasLive || $current['sheet_id'] !== $c['sheetId']);
            if ($c['baseVersion'] !== $currentVersion) {
                $results[] = self::result($c, 'version_conflict', null, $currentVersion);
                continue;
            }

            // Neues Spiel: Nummer = Anzahl nicht geloeschter Spiele im Bogen + 1 (Tombstones belegen keine Nummer).
            // Die Gruppenzeile ist gesperrt, zwei gleichzeitige "Spiel 7" koennen also nicht beide durchgehen.
            $gameNumber = null;
            if ($c['kind'] === 'game' && $currentVersion === 0) {
                $countGames->execute([$groupId, $c['sheetId']]);
                $gameNumber = (int) $countGames->fetchColumn() + 1;
                $countGames->closeCursor();
                if ($gameNumber > self::MAX_GAMES_PER_SHEET) {
                    throw new HttpError(413, 'limit_exceeded', ['index' => $index]);
                }
                if (!$c['forceAppend'] && $c['expectedGameNumber'] !== $gameNumber) {
                    $insertRejected->execute([$groupId, $c['clientChangeId'], 'number_taken', $gameNumber]);
                    $results[] = self::result($c, 'number_taken', null, null, $gameNumber);
                    continue;
                }
            }

            if ($currentVersion === 0) {
                $countEntities->execute([$groupId]);
                $entities = (int) $countEntities->fetchColumn();
                $countEntities->closeCursor();
                if ($entities >= self::MAX_ENTITIES_PER_GROUP) {
                    throw new HttpError(413, 'limit_exceeded', ['index' => $index]);
                }
            }

            // Wiederhergestelltes oder verschobenes Spiel: Limit im Zielbogen pruefen (neue Spiele oben).
            if ($c['kind'] === 'game' && $currentVersion > 0 && $becomesLive) {
                $countGames->execute([$groupId, $c['sheetId']]);
                $games = (int) $countGames->fetchColumn();
                $countGames->closeCursor();
                if ($games >= self::MAX_GAMES_PER_SHEET) {
                    throw new HttpError(413, 'limit_exceeded', ['index' => $index]);
                }
            }

            if ($c['kind'] === 'sheet' && $becomesLive) {
                $countSheets->execute([$groupId]);
                $sheets = (int) $countSheets->fetchColumn();
                $countSheets->closeCursor();
                if ($sheets >= self::MAX_SHEETS_PER_GROUP) {
                    throw new HttpError(413, 'limit_exceeded', ['index' => $index]);
                }
            }

            if ($lastSeq >= self::MAX_LOG_ROWS_PER_GROUP) {
                throw new HttpError(413, 'limit_exceeded', ['index' => $index]);
            }
            $seq = ++$lastSeq;
            $version = $currentVersion + 1;
            $payload = $c['payload'] === null ? null : json_encode($c['payload'], JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR);
            $deleted = $c['deleted'] ? 1 : 0;
            if ($currentVersion === 0) {
                $insertEntity->execute([$groupId, $c['kind'], $c['entityId'], $c['sheetId'], $deleted, $payload, $seq, $seq]);
            } else {
                $updateEntity->execute([$c['sheetId'], $version, $deleted, $payload, $seq, $groupId, $c['kind'], $c['entityId']]);
            }
            $insertChange->execute([
                $groupId, $seq, $c['clientChangeId'], $c['kind'], $c['entityId'], $c['sheetId'],
                $version, $deleted, $payload, $c['deviceName'],
            ]);
            $results[] = self::result($c, 'applied', $seq, $version, $gameNumber);
        }

        $pdo->prepare('UPDATE `groups` SET last_seq = ? WHERE id = ?')->execute([$lastSeq, $groupId]);
        return ['seq' => $lastSeq, 'results' => $results];
    }

    /**
     * Aenderungen mit seq > after, hoechstens $limit. Bei hasMore ist seq die zuletzt gelieferte seq,
     * sonst der aktuelle Stand der Gruppe.
     *
     * @return array{seq:int,changes:list<array<string,mixed>>,hasMore:bool}
     */
    public static function pull(int $groupId, int $after, int $limit = self::MAX_PULL): array
    {
        $pdo = Db::pdo();
        $st = $pdo->prepare('SELECT last_seq FROM `groups` WHERE id = ?');
        $st->execute([$groupId]);
        $lastSeq = (int) $st->fetchColumn();

        $st = $pdo->prepare(
            'SELECT seq, kind, entity_id, sheet_id, version, deleted, payload, device_name, at
             FROM changes WHERE group_id = ? AND seq > ? AND seq <= ? ORDER BY seq LIMIT ?'
        );
        $st->bindValue(1, $groupId, PDO::PARAM_INT);
        $st->bindValue(2, $after, PDO::PARAM_INT);
        $st->bindValue(3, $lastSeq, PDO::PARAM_INT);
        $st->bindValue(4, $limit + 1, PDO::PARAM_INT);
        $st->execute();
        $rows = $st->fetchAll();
        $hasMore = count($rows) > $limit;
        if ($hasMore) {
            array_pop($rows);
        }
        $changes = [];
        foreach ($rows as $r) {
            $changes[] = [
                'seq' => (int) $r['seq'],
                'kind' => (string) $r['kind'],
                'entityId' => (string) $r['entity_id'],
                'sheetId' => $r['sheet_id'] === null ? null : (string) $r['sheet_id'],
                'version' => (int) $r['version'],
                'deleted' => (bool) $r['deleted'],
                // als Objekt dekodieren: {} bleibt {} beim erneuten Kodieren
                'payload' => $r['payload'] === null ? null : json_decode((string) $r['payload'], false, 64, JSON_THROW_ON_ERROR),
                'deviceName' => (string) $r['device_name'],
                'at' => str_replace(' ', 'T', (string) $r['at']) . 'Z',
            ];
        }
        $seq = $hasMore ? $changes[count($changes) - 1]['seq'] : $lastSeq;
        return ['seq' => $seq, 'changes' => $changes, 'hasMore' => $hasMore];
    }

    /**
     * Prueft und normalisiert eine Liste von ChangeInput. 400 invalid_change mit index bei Fehlern.
     *
     * @param mixed $changes
     * @return list<array<string,mixed>>
     */
    public static function validateAll(mixed $changes): array
    {
        if (!is_array($changes) || !array_is_list($changes)) {
            throw new HttpError(400, 'invalid_request');
        }
        $out = [];
        foreach ($changes as $i => $c) {
            $out[] = self::validate($c, $i);
        }
        return $out;
    }

    /** @return array<string,mixed> */
    private static function validate(mixed $c, int $index): array
    {
        $bad = static fn () => new HttpError(400, 'invalid_change', ['index' => $index]);
        // Eine Aenderung ist ein JSON-Objekt (readJsonBody laesst Objekte als stdClass).
        if (!$c instanceof stdClass) {
            throw $bad();
        }
        $c = (array) $c;
        $id = static fn (mixed $v): bool => is_string($v) && preg_match('/^[A-Za-z0-9_-]{1,64}$/', $v) === 1;
        $kind = $c['kind'] ?? null;
        $sheetId = $c['sheetId'] ?? null;
        $expected = $c['expectedGameNumber'] ?? null;
        $device = $c['deviceName'] ?? null;
        $payload = $c['payload'] ?? null;
        $ok = $id($c['clientChangeId'] ?? null)
            && in_array($kind, self::KINDS, true)
            && $id($c['entityId'] ?? null)
            && ($sheetId === null || $id($sheetId))
            && is_int($c['baseVersion'] ?? null) && $c['baseVersion'] >= 0
            && ($expected === null || is_int($expected) && $expected >= 1)
            && is_bool($c['forceAppend'] ?? false)
            && is_bool($c['deleted'] ?? false)
            // payload ist ein JSON-Objekt oder null
            && ($payload === null || $payload instanceof stdClass)
            && is_string($device) && trim($device) !== ''
            // Spiele gehoeren zu einem Bogen; ein neues Spiel nennt seine erwartete Nummer oder haengt bewusst an.
            && ($kind !== 'game' || $sheetId !== null)
            && ($kind !== 'game' || $c['baseVersion'] !== 0 || $expected !== null || ($c['forceAppend'] ?? false) === true)
            && (function_exists('mb_strlen') ? mb_strlen($device, 'UTF-8') : strlen($device)) <= 40;
        if (!$ok) {
            throw $bad();
        }
        if ($payload !== null
            && strlen(json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR)) > self::MAX_PAYLOAD_BYTES) {
            throw new HttpError(413, 'limit_exceeded', ['index' => $index]);
        }
        return [
            'clientChangeId' => $c['clientChangeId'],
            'kind' => $kind,
            'entityId' => $c['entityId'],
            'sheetId' => $sheetId,
            'baseVersion' => $c['baseVersion'],
            'expectedGameNumber' => $expected,
            'forceAppend' => (bool) ($c['forceAppend'] ?? false),
            'deleted' => (bool) ($c['deleted'] ?? false),
            'payload' => $payload,
            'deviceName' => $device,
        ];
    }

    /** @return array<string,mixed> */
    private static function result(array $c, string $status, ?int $seq, ?int $version, ?int $gameNumber = null): array
    {
        return [
            'clientChangeId' => $c['clientChangeId'],
            'status' => $status,
            'seq' => $seq,
            'version' => $version,
            'currentGameNumber' => $gameNumber,
        ];
    }
}

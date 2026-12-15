# Gruppen-Sync: Server (PHP/MariaDB auf Strato) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ein Sync-Server auf `mein-naechster-urlaub.de`, der Gruppen per Schluessel verwaltet, Aenderungen mit Server-Reihenfolge speichert und die Spielnummer-Pruefung beim Hinzufuegen erzwingt; dazu die Landingpage fuer Einladungslinks.

**Architecture:** Kleine PHP-8.4-API (ein Router, PDO gegen MariaDB 11.8) unter `server/`. Pro Gruppe ein atomarer Zaehler (`groups.last_seq`, per `UPDATE ... last_seq = last_seq + 1` in einer Transaktion) ordnet alle Aenderungen. Der Server speichert Entitaeten (Gruppe, Bogen, Spiel, Spieler) mit Version + Tombstone und ein Aenderungsprotokoll. Getestet wird ohne lokales PHP ueber **Vertragstests in Jest**, die gegen die echte Test-Domain laufen (`SYNC_BASE_URL`), sonst uebersprungen.

**Tech Stack:** PHP 8.4, MariaDB 11.8, Apache `.htaccess` (Strato Starter), SFTP-Upload; TypeScript + Jest fuer Vertragstests.

**Spec:** [docs/superpowers/specs/2026-12-10-gruppen-sync-design.md](../specs/2026-12-10-gruppen-sync-design.md)

**Folgeplan:** App-Client (Sync-Schicht, "Gruppe teilen", Beitreten, Konfliktdialog, QR-Code) — wird nach dem Go aus Task 1 geschrieben und nutzt die Typen aus Task 2.

## Global Constraints

- Hosting: Strato Hosting Starter, **PHP 8.4**, **MariaDB 11.8**, kein Node, keine Dauerprozesse, kein Push.
- Kein Konto/Login. Gruppenschluessel: zufaellig, >= 128 Bit (hex, 32 Zeichen), gibt Lesen + Schreiben. Admin-Token (separat, nur Ersteller): Loeschen und Schluessel erneuern.
- Schluessel und Admin-Token werden serverseitig nur als SHA-256-Hash gespeichert.
- Reihenfolge bestimmt der Server (nie Client-Uhr). Spielnummer = Position unter nicht geloeschten Spielen in Server-Reihenfolge; Tombstones belegen keine Nummer.
- Idempotenz: `clientChangeId` pro Gruppe eindeutig; Wiederholung liefert das urspruengliche Ergebnis.
- Geloeschte Gruppe -> HTTP 410; unbekannter/erneuerter Schluessel -> HTTP 404.
- Limits (Testgroessenordnung): bis 100 Spiele/Bogen, 50 Boegen/Gruppe, 10 Geraete; Request-Body <= 256 KB.
- Keine Zugangsdaten im Repo: `server/config.php` ist gitignored, nur `server/config.example.php` ist eingecheckt.
- Web-Build auf GitHub Pages synct mit (Thomas, 2026-12-15): CORS fuer erlaubte Herkuenfte (Task 6). Kein Universal/App-Link.
- Nur-Android/iOS-unabhaengig: keine App-Aenderung in diesem Plan ausser einer reinen Typdatei.
- Vor dem Commit: `npm run typecheck`, `npm run lint`, `npm test`.

## Review Focus

- Zwei gleichzeitige POSTs auf dieselbe Gruppe bekommen verschiedene, lueckenlose `seq` (Task 1 und 3).
- Wiederholter Request nach Netzabbruch zaehlt ein Spiel nicht doppelt (Task 3).
- Spiel loeschen und danach "Spiel 8"-Erwartung eines anderen Handys: Nummer folgt dem Zaehlstand ohne Tombstones (Task 4).
- Kaputtes/zu grosses JSON, unbekannte `kind`, fehlende Felder: 400/413 mit JSON-Fehler, kein PHP-Warning im Body (Task 5).
- Aufruf mit erneuertem oder geloeschtem Schluessel: 404 bzw. 410, nie Daten einer anderen Gruppe (Task 4).

---

## File Structure

| Datei | Aufgabe |
|---|---|
| `server/public/.htaccess` | Rewrite `/api/v1/*` -> `api/v1/index.php`, `/g/<key>` -> `g.php`; PHP-Fehler nie im Body |
| `server/public/api/v1/index.php` | Router + JSON-Helfer, ruft `Handlers` |
| `server/src/Db.php` | PDO-Verbindung aus `config.php` |
| `server/src/Groups.php` | Anlegen, Schluessel pruefen, Loeschen, Erneuern |
| `server/src/Changes.php` | Aenderungen anwenden/lesen, Zaehler, Spielnummer-Pruefung |
| `server/src/RateLimit.php` | Anfragen pro IP/Minute |
| `server/schema.sql` | Tabellen `groups`, `entities`, `changes`, `rate_limit` |
| `server/config.example.php` | Vorlage fuer DB-Zugang |
| `server/public/g.php` | Landingpage Einladungslink |
| `server/spike/spike.php` | Hosting-Spike (wird nach Go entfernt) |
| `src/data/sync/syncApiTypes.ts` | Request-/Response-Typen (Vertrag fuer Server-Tests und Folgeplan) |
| `__tests__/integration/syncServer.contract.test.ts` | Vertragstests gegen `SYNC_BASE_URL` |
| `docs/sync-server.md` | Deployment (SFTP, DB anlegen, Config) |

---

### Task 1: Hosting-Spike mit Go/No-Go

**Files:**
- Create: `server/spike/spike.php`, `server/public/.htaccess` (Spike-Fassung), `docs/sync-server.md` (Abschnitt "Spike-Ergebnis")
- Modify: `.gitignore` (Zeile `server/config.php`)

**Interfaces:**
- Produces: Entscheidung Go/No-Go; bestaetigte Werte (PHP-Version, `.htaccess`-Rewrite geht, Header `X-Admin-Token` kommt an, atomarer Zaehler unter Parallelitaet).

Manuelle Schritte sind mit **[Thomas]** markiert (Zugang zu Strato noetig).

- [ ] **Step 1: [Thomas] MariaDB-Datenbank im Strato-Kundenbereich anlegen**, PHP 8.4 fuer die Domain waehlen; Host, DB-Name, Benutzer, Passwort notieren (nicht ins Repo, nicht in den Chat).
- [ ] **Step 2: `server/spike/spike.php` schreiben:** liefert JSON mit `phpVersion`, `pdoMariaDbOk` (Verbindung ueber `server/config.php`), `headerSeen` (Wert von `X-Admin-Token`), und `?action=counter` fuehrt in einer Transaktion `UPDATE spike_counter SET n = n + 1 WHERE id = 1` + `SELECT n` aus und gibt `n` zurueck. Tabelle `spike_counter(id INT PRIMARY KEY, n INT)` mit einer Zeile.
- [ ] **Step 3: `.htaccess` mit Rewrite `^api/v1/(.*)$ -> api/v1/index.php` und Fehlerausgabe aus (`php_flag display_errors off`) anlegen; `server/config.php` in `.gitignore` aufnehmen.**
- [ ] **Step 4: [Thomas] `server/` per SFTP nach Strato hochladen** (Webroot der Domain) und `config.php` dort aus `config.example.php` (Task 2) bzw. von Hand anlegen.
- [ ] **Step 5: Vertragstest `spike: 20 parallele Zaehler-Aufrufe liefern 20 verschiedene, lueckenlose Werte`** in `__tests__/integration/syncServer.contract.test.ts` (Abschnitt `describe('spike')`, wird in Task 6 entfernt). Assertion: sortierte Werte == `[n0+1 ... n0+20]`. Zusaetzlich: `phpVersion` beginnt mit `8.4`, `headerSeen` == gesendeter Wert, HTTPS-URL antwortet.
- [ ] **Step 6: Test ausfuehren**

Run: `SYNC_BASE_URL=https://mein-naechster-urlaub.de npx jest __tests__/integration/syncServer.contract.test.ts` (PowerShell: `$env:SYNC_BASE_URL=...`)
Expected: PASS. **Go**, wenn alles gruen; **No-Go** (Plan stoppen, mit Thomas klaeren), wenn MariaDB, Rewrite, Header oder Zaehler scheitern.
- [x] **Step 7: Request-Limits messen:** 5 Minuten lang alle 3 s von 5 parallelen Clients `GET` ausfuehren; Ergebnis (Fehlerrate, Latenz) in `docs/sync-server.md` notieren. Bei Fehlern > 1 % Polling-Intervall im Folgeplan anheben. **Erledigt 2026-12-15:** 501 Anfragen, 0 Fehler, p95 149 ms (Workflow-Eingabe `loadtest`).
- [ ] **Step 8: Commit** `docs(sync): Hosting-Spike und Ergebnis` (Spike-Dateien, Test, Doku).

---

### Task 2: Schema, Config, Router-Grundgeruest, API-Typen

**Files:**
- Create: `server/schema.sql`, `server/config.example.php`, `server/src/Db.php`, `server/public/api/v1/index.php`, `src/data/sync/syncApiTypes.ts`
- Modify: `server/public/.htaccess`
- Test: `__tests__/integration/syncServer.contract.test.ts`

**Interfaces:**
- Produces (TypeScript, `src/data/sync/syncApiTypes.ts`):
  - `type SyncKind = 'group' | 'sheet' | 'game' | 'player'`
  - `interface ChangeInput { clientChangeId: string; kind: SyncKind; entityId: string; sheetId: string | null; baseVersion: number; expectedGameNumber: number | null; forceAppend: boolean; deleted: boolean; payload: unknown; deviceName: string }` — `baseVersion` 0 = neue Entitaet
  - `interface ChangeRecord { seq: number; kind: SyncKind; entityId: string; sheetId: string | null; version: number; deleted: boolean; payload: unknown; deviceName: string; at: string }`
  - `type ChangeStatus = 'applied' | 'duplicate' | 'number_taken' | 'version_conflict'`
  - `interface ChangeResult { clientChangeId: string; status: ChangeStatus; seq: number | null; version: number | null; currentGameNumber: number | null }`
  - `interface CreateGroupRequest { name: string; deviceName: string; initial: ChangeInput[] }`; `interface CreateGroupResponse { groupKey: string; adminToken: string; seq: number }`
  - `interface PullResponse { seq: number; changes: ChangeRecord[] }`; `interface PushResponse { seq: number; results: ChangeResult[] }`; `interface ApiError { error: string }`
- Schema: `groups(id, key_hash UNIQUE, admin_hash, name, last_seq, deleted_at, created_at)`, `entities(group_id, kind, entity_id, sheet_id, version, deleted, payload JSON, first_seq, last_seq, PRIMARY KEY(group_id, kind, entity_id))`, `changes(group_id, seq, client_change_id, kind, entity_id, sheet_id, version, deleted, payload JSON, device_name, at, PRIMARY KEY(group_id, seq), UNIQUE(group_id, client_change_id))`, `rate_limit(ip_hash, minute, hits, PRIMARY KEY(ip_hash, minute))`.

- [ ] **Step 1: Failing test `unbekannte Route liefert 404 mit JSON {error}`** — `GET {base}/api/v1/nope` -> Status 404, `content-type` JSON, Body `{ error: 'not_found' }`. Test-Setup: `const BASE = process.env.SYNC_BASE_URL; (BASE ? describe : describe.skip)('sync server contract', ...)`.
- [ ] **Step 2: Test ausfuehren, muss fehlschlagen** (Run: wie Task 1; Expected: FAIL, Router fehlt).
- [ ] **Step 3: `server/schema.sql` und `server/config.example.php` anlegen** (Felder oben; Config liefert `['host','name','user','pass']`). `Db::pdo(): PDO` mit `ERRMODE_EXCEPTION`, `utf8mb4`, Transaktionen.
- [ ] **Step 4: `index.php`-Router:** `route(string $method, string $path): void` mit JSON-Helfern `jsonOut(int $status, array $body)`, globalem Exception-Handler (liefert `{error:'server_error'}` mit 500, nie PHP-Text), Body-Limit 256 KB (413 `payload_too_large`), ungueltiges JSON 400 `invalid_json`.
- [ ] **Step 5: `syncApiTypes.ts` mit den Typen oben anlegen.**
- [ ] **Step 6: [Thomas] Schema in die Strato-MariaDB einspielen, Dateien hochladen.** Test ausfuehren, Expected: PASS.
- [ ] **Step 7: Commit** `feat(sync): Schema, Router-Grundgeruest und API-Typen`.

---

### Task 3: Gruppe anlegen, Aenderungen senden und lesen (Zaehler, Idempotenz, Versionen)

**Files:**
- Create: `server/src/Groups.php`, `server/src/Changes.php`
- Modify: `server/public/api/v1/index.php`
- Test: `__tests__/integration/syncServer.contract.test.ts`

**Interfaces:**
- Consumes: Typen und Schema aus Task 2.
- Produces: `POST /api/v1/groups` (Body `CreateGroupRequest`) -> 201 `CreateGroupResponse`; `POST /api/v1/groups/{key}/changes` (Body `{ changes: ChangeInput[] }`) -> 200 `PushResponse`; `GET /api/v1/groups/{key}/changes?after=N` -> 200 `PullResponse` (nur `seq > N`, aufsteigend).
- PHP: `Groups::create(string $name, string $deviceName, array $initial): array`, `Groups::resolve(string $key): array` (wirft 404/410), `Changes::push(int $groupId, array $changes, string $deviceName): array`, `Changes::pull(int $groupId, int $after): array`.

- [ ] **Step 1: Failing Tests** (Helfer `createGroup()` im Test):
  - `Gruppe anlegen liefert 32-stelligen Hex-Schluessel, Admin-Token und seq >= 0`
  - `initial-Aenderungen erscheinen bei pull(after=0) in aufsteigender seq`
  - `push mit neuer Entitaet: status applied, version 1; erneuter push mit gleicher clientChangeId: status duplicate und identisches seq/version`
  - `push mit baseVersion 1 auf Version 1 -> applied, version 2; mit veralteter baseVersion 1 danach -> version_conflict`
  - `20 parallele pushes auf dieselbe Gruppe liefern 20 verschiedene, lueckenlose seq`
  - `geloeschtes Spiel (deleted: true) erscheint als Tombstone im pull, nicht als fehlend`
- [ ] **Step 2: Tests ausfuehren, alle fehlschlagen.**
- [ ] **Step 3: `Groups::create`:** Schluessel `bin2hex(random_bytes(16))`, Admin-Token `bin2hex(random_bytes(16))`, nur SHA-256 speichern; legt `initial` wie `push` an. `Groups::resolve` hasht den Schluessel, 404 wenn unbekannt, 410 wenn `deleted_at` gesetzt.
- [ ] **Step 4: `Changes::push`:** je Gruppe eine Transaktion; Zaehler per `UPDATE groups SET last_seq = last_seq + 1 WHERE id = ?` plus `SELECT last_seq` (Zeilensperre serialisiert Schreiber). Pro Aenderung: `client_change_id` schon vorhanden -> `duplicate` mit gespeicherten Werten; `baseVersion` != aktuelle Version -> `version_conflict` (kein seq verbraucht); sonst Entitaet upserten (`version + 1`, `first_seq` nur beim Anlegen), Protokollzeile schreiben, `applied`.
- [ ] **Step 5: `Changes::pull`** liefert `changes` mit `seq > after`, sortiert nach `seq`, plus aktuelles `groups.last_seq` als `seq`.
- [ ] **Step 6: Router-Routen verdrahten, hochladen, Tests ausfuehren.** Expected: PASS.
- [ ] **Step 7: Commit** `feat(sync): Gruppe anlegen sowie Aenderungen senden und lesen`.

---

### Task 4: Spielnummer-Pruefung, Admin-Funktionen, Fehlerfaelle

**Files:**
- Modify: `server/src/Changes.php`, `server/src/Groups.php`, `server/public/api/v1/index.php`
- Test: `__tests__/integration/syncServer.contract.test.ts`

**Interfaces:**
- Consumes: `Changes::push` aus Task 3.
- Produces: `DELETE /api/v1/groups/{key}` und `POST /api/v1/groups/{key}/rotate` (beide Header `X-Admin-Token`); `rotate` -> 200 `{ groupKey: string }`. Neue Spiele (`kind 'game'`, `baseVersion 0`, `forceAppend false`) pruefen `expectedGameNumber` == Anzahl nicht geloeschter Spiele im selben `sheetId` + 1; sonst Status `number_taken` mit `currentGameNumber` = naechste freie Nummer, ohne seq zu verbrauchen.
- PHP: `Groups::delete(int $groupId): void` (setzt `deleted_at`, loescht `payload`-Inhalte der Entitaeten), `Groups::rotate(int $groupId): string`, `Groups::requireAdmin(array $group, ?string $token): void` (403 `forbidden`).

- [ ] **Step 1: Failing Tests:**
  - `zweites Spiel mit expectedGameNumber 1 im selben Bogen -> number_taken, currentGameNumber 2`
  - `forceAppend true ueberspringt die Pruefung und haengt das Spiel hinten an (Position 2)`
  - `nach Loeschen von Spiel 1 (Tombstone) verlangt ein neues Spiel expectedGameNumber 1, nicht 2` (Tombstones belegen keine Nummer)
  - `Spiele in einem anderen Bogen zaehlen nicht mit`
  - `wiederholter Push eines abgelehnten number_taken-Spiels mit gleicher clientChangeId liefert wieder number_taken, legt nichts an`
  - `DELETE ohne/mit falschem X-Admin-Token -> 403; mit richtigem -> 204; danach pull -> 410`
  - `rotate: neuer Schluessel funktioniert, alter -> 404; Daten bleiben erhalten`
  - `unbekannter Schluessel -> 404, Schluessel einer anderen Gruppe liefert nie fremde Daten`
- [ ] **Step 2: Tests ausfuehren, fehlschlagen.**
- [ ] **Step 3: Spielnummer-Pruefung in `Changes::push` ergaenzen** (innerhalb der Zaehler-Transaktion, damit zwei gleichzeitige "Spiel 7" nicht beide durchgehen). Abgelehnte Aenderungen werden unter ihrer `clientChangeId` vermerkt, damit Wiederholungen dasselbe Ergebnis liefern, ohne `seq` zu belegen (Tabelle `changes` bekommt dafuer keine Zeile; separate Spalte/Tabelle `rejected(group_id, client_change_id, status, current_game_number)` in `schema.sql`).
- [ ] **Step 4: `Groups::delete/rotate/requireAdmin` und Router-Routen.** Admin-Token-Vergleich mit `hash_equals`.
- [ ] **Step 5: Schema-Aenderung einspielen, hochladen, Tests ausfuehren.** Expected: PASS.
- [ ] **Step 6: Commit** `feat(sync): Spielnummer-Pruefung sowie Loeschen und Erneuern von Gruppen`.

---

### Task 5: Limits, Rate-Limit, Validierung

**Files:**
- Create: `server/src/RateLimit.php`
- Modify: `server/public/api/v1/index.php`, `server/src/Changes.php`
- Test: `__tests__/integration/syncServer.contract.test.ts`

**Interfaces:**
- Produces: `RateLimit::check(string $ip): void` (429 `rate_limited` ueber 120 Anfragen/Minute/IP; IP nur gehasht gespeichert); Validierungsfehler 400 `invalid_change` mit `{ error, index }`; Gruppen-Limits 413 `limit_exceeded` (> 50 Boegen, > 100 Spiele je Bogen, > 20 Aenderungen je Request).

- [ ] **Step 1: Failing Tests:** `Body > 256 KB -> 413 payload_too_large`; `kind 'foo' -> 400 invalid_change mit index 0`; `fehlende clientChangeId -> 400`; `Antwort enthaelt bei Fehlern nie "Warning:" oder "Fatal error"`; `51. Bogen -> 413 limit_exceeded`; `130 Anfragen in einer Minute von einer IP -> mindestens eine 429` (Test mit `jest.setTimeout(90000)`, nur wenn `SYNC_TEST_RATELIMIT=1`).
- [ ] **Step 2: Tests ausfuehren, fehlschlagen.**
- [ ] **Step 3: Validierung in `Changes::push` (Typen, UUID-aehnliche IDs <= 64 Zeichen, `deviceName` <= 40 Zeichen, `payload` als Objekt) und `RateLimit::check` implementieren;** Aufruf am Routeranfang.
- [ ] **Step 4: Hochladen, Tests ausfuehren.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(sync): Validierung und Rate-Limit`.

---

### Task 6: Landingpage, CORS, Spike entfernen, Deployment-Doku

> Ergaenzt 2026-12-15 (Thomas): CORS fuer die Web-App auf GitHub Pages und Knopf "Im Browser oeffnen".

**Files:**
- Create: `server/public/g.php`
- Modify: `server/public/.htaccess`, `server/public/api/v1/index.php`, `server/src/Db.php`, `server/config.example.php`, `docs/sync-server.md`, `__tests__/integration/syncServer.contract.test.ts`, `.github/workflows/sync-spike.yml`
- Delete: `server/spike/spike.php` und der `describe('spike')`-Block

**Interfaces:**
- Produces: `GET /g/<key>` -> HTML (200) mit Anleitung "App oeffnen -> Gruppe beitreten -> Link einfuegen", dem vollstaendigen Link und einem Kopieren-Knopf; **kein Datenabruf** und kein Gruppenname (Schluessel wird nur angezeigt). Ungueltiger Schluessel (nicht 32 Hex-Zeichen) -> 404-Seite. Zusaetzlich Knopf "Im Browser oeffnen" -> `<web_app_url>#join=<key>` (Standard `https://thomasthiessenhusen.github.io/doppelkopf-schreiber/`).
- Produces (CORS): fuer erlaubte `Origin` (config `cors_origins`, Standard Pages + `http://localhost:8081`) auf allen API-Antworten `Access-Control-Allow-Origin: <origin>`, `Vary: Origin`, `Access-Control-Expose-Headers: Retry-After`; `OPTIONS` -> 204 mit `Access-Control-Allow-Methods: GET, POST, DELETE, OPTIONS`, `Access-Control-Allow-Headers: Content-Type, X-Admin-Token`, `Access-Control-Max-Age: 600`, ohne DB-Zugriff. Fremde Origin -> kein `Access-Control-Allow-Origin`.

- [ ] **Step 1: Failing Tests:** `GET /g/<32 hex> -> 200, text/html, enthaelt den Link`; `GET /g/xyz -> 404`; `die Seite enthaelt keinen Gruppennamen und keine Daten` (Gruppe mit Namen "Geheim" anlegen, Seite darf "Geheim" nicht enthalten); `Seite enthaelt Knopf zur Web-App mit #join=<key>`; `Preflight von GitHub Pages -> 204 mit CORS-Headern`; `GET/Fehlerantwort mit erlaubter Origin traegt Access-Control-Allow-Origin`; `fremde Origin bekommt keinen Access-Control-Allow-Origin`.
- [ ] **Step 2: Tests ausfuehren, fehlschlagen.**
- [ ] **Step 3: `g.php` schreiben** (Schluessel per Regex `^[0-9a-f]{32}$` pruefen, HTML-escaped ausgeben, `<meta name="robots" content="noindex">`).
- [ ] **Step 4: Spike-Datei und -Test entfernen; `docs/sync-server.md` finalisieren:** DB anlegen, `config.php` aus Vorlage, SFTP-Upload der Ordner `server/public` und `server/src`, `schema.sql` einspielen, Vertragstests ausfuehren, Schluessel-Rotation und Admin-Token erklaeren.
- [ ] **Step 5: Gesamttest:** `npm run typecheck`, `npm run lint`, `npm test`, dazu `SYNC_BASE_URL=... npx jest __tests__/integration/syncServer.contract.test.ts`. Expected: alles PASS (Vertragstests ohne `SYNC_BASE_URL` werden uebersprungen).
- [ ] **Step 6: Commit** `feat(sync): Landingpage fuer Einladungslinks und Deployment-Doku`.

---

## Self-Review (Spec-Abdeckung)

- Gruppenschluessel/Admin-Token/Rotation/Loeschen: Tasks 3-4. Server-Reihenfolge + Zaehler: Task 3. Tombstones: Tasks 3-4. Spielnummer-Pruefung inkl. `forceAppend`: Task 4. Idempotenz: Tasks 3-4. Hosting-Spike mit Go/No-Go: Task 1. Landingpage: Task 6. Limits/Rate-Limit: Task 5.
- **Bewusst nicht in diesem Plan** (Folgeplan App-Client): Polling und Backoff, Offline-Warteschlange und Zustand "wartet auf Entscheidung", Spieler-Zuordnung, "Gruppe teilen"/Beitreten, QR-Code, Anzeigename, Hinweis "nicht mehr geteilt". Weiche Sperre ist laut Design Version 2. Web-Client (`#join=` auswerten, Sync im Browser) gehoert in den Folgeplan; der Server ist dafuer mit CORS vorbereitet (Task 6).
- Typkonsistenz: `ChangeInput`, `ChangeResult`, `PullResponse`, `PushResponse` nur in `syncApiTypes.ts` definiert; Status-Werte identisch zu Task 4.

# Sync-Server (mein-naechster-urlaub.de, Strato Hosting Starter)

Design: [specs/2026-12-10-gruppen-sync-design.md](superpowers/specs/2026-12-10-gruppen-sync-design.md) ·
Plan: [plans/2026-12-10-gruppen-sync-server.md](superpowers/plans/2026-12-10-gruppen-sync-server.md) ·
API-Typen: [src/data/sync/syncApiTypes.ts](../src/data/sync/syncApiTypes.ts)

Kleine PHP-API (PHP 8.4, MariaDB 11.8) ohne Konten: Wer den Gruppenschluessel kennt, darf lesen und schreiben.
Der Server bestimmt die Reihenfolge aller Aenderungen (`seq`) und prueft die Spielnummer beim Hinzufuegen.

## Aufbau auf Strato

```
/                         Hauptverzeichnis (SFTP-Login), nicht per Web erreichbar
├── config.php            Zugangsdaten (aus server/config.example.php), nie ins Repo
├── src/                  = server/src/   (Db, Groups, Changes, RateLimit)
└── spike/                Webroot: Ziel der Domain mein-naechster-urlaub.de
    ├── .htaccess         = server/public/.htaccess
    ├── g.php             = server/public/g.php        (Landingpage /g/<schluessel>)
    └── api/v1/index.php  = server/public/api/v1/index.php
```

Der Ordnername `spike` stammt aus dem Hosting-Test und bleibt, weil die Domain darauf zeigt.
Das Zertifikat der Hauptdomain deckt HTTPS ab; einer Subdomain liess es sich nicht zuweisen.

## Neu einrichten

1. Im Strato-Kundenbereich PHP 8.4 fuer die Domain waehlen und eine MariaDB-Datenbank anlegen.
   Zugangsdaten nicht ins Repo und nicht in einen Chat.
2. `server/config.example.php` als `config.php` ins Hauptverzeichnis kopieren und ausfuellen.
   `ip_salt` auf einen langen Zufallswert setzen. Optional: `cors_origins`, `public_base_url`, `web_app_url`.
3. `server/schema.sql` in phpMyAdmin importieren. Alle Tabellen nutzen `CREATE TABLE IF NOT EXISTS`;
   ein erneuter Import nach einer Schema-Erweiterung laesst bestehende Daten unberuehrt.
4. Per SFTP hochladen: Inhalt von `server/public/` in den Webroot (inkl. der versteckten `.htaccess`),
   `server/src/` als `src/` ins Hauptverzeichnis.
5. Vertragstests ausfuehren (siehe unten). Alles gruen = einsatzbereit.

Bei Aenderungen nur die geaenderten Dateien an dieselbe Stelle hochladen; bei Schema-Aenderungen vorher Schritt 3.

## Vertragstests

Die Tests in `__tests__/integration/syncServer.contract.test.ts` laufen gegen den echten Server und werden
ohne `SYNC_BASE_URL` uebersprungen. Das Firmennetz sperrt die Domain, deshalb laufen sie meist ueber GitHub:

```
gh workflow run sync-spike.yml                      # alle Tests, Branch main
gh workflow run sync-spike.yml --ref <branch>       # Stand eines Branches
gh workflow run sync-spike.yml -f ratelimit=true    # nur Rate-Limit (IP danach 1 Minute gesperrt)
gh workflow run sync-spike.yml -f loadtest=true     # nur Lasttest (5 Minuten, Ergebnis-Zeile LOADTEST im Log)
```

Ausserhalb des Firmennetzes geht es auch lokal: `SYNC_BASE_URL=https://mein-naechster-urlaub.de npx jest syncServer`.
Die Tests legen Testgruppen an und loeschen sie am Ende wieder (die Zeilen bleiben als geloescht stehen).

## API (v1)

| Methode und Pfad | Zweck | Antwort |
|---|---|---|
| `POST /api/v1/groups` | Gruppe anlegen (`groupKey`, `adminToken` vom Client, `name`, `deviceName`, `initial`); wiederholbar | 201 `groupKey`, `adminToken`, `seq`; 409 `key_taken` |
| `POST /api/v1/groups/{key}/changes` | Aenderungen senden (`changes`, hoechstens 20) | 200 `seq`, `results` |
| `GET /api/v1/groups/{key}/changes?after=N&limit=L` | Aenderungen mit `seq > N` lesen, hoechstens L (1..500, Standard 500) | 200 `seq`, `changes`, `hasMore` |
| `DELETE /api/v1/groups/{key}` + `X-Admin-Token` | Gruppe loeschen, Inhalte entfernen | 204, danach 410 |
| `POST /api/v1/groups/{key}/rotate` + `X-Admin-Token` | Schluessel durch `groupKey` aus dem Body ersetzen; wiederholbar | 200 `groupKey`, alter Schluessel 404 |
| `GET /g/{key}` | Landingpage fuer Einladungslinks | HTML, ohne Gruppendaten |

Status je Aenderung: `applied`, `duplicate` (gleiche `clientChangeId` schon verarbeitet), `version_conflict`
(veraltete `baseVersion`), `number_taken` (neues Spiel nennt nicht die naechste freie Nummer; `currentGameNumber`
sagt welche). `forceAppend: true` haengt ein Spiel ohne Pruefung hinten an.

Fehler kommen immer als JSON `{ "error": "..." }`: 400 `invalid_json` / `invalid_request` / `invalid_change`
(mit `index`), 403 `forbidden`, 404 `not_found`, 405, 410 `gone`, 413 `payload_too_large` / `limit_exceeded`,
429 `rate_limited` (mit `Retry-After`), 500 `server_error` (Details nur im Server-Log).

## Schluessel und Admin-Token

- **Erzeugt vom Client** (je 16 Zufallsbytes, 32 Hex-Zeichen). Dadurch sind Anlegen und Erneuern nach einer
  verlorenen Antwort einfach wiederholbar: gleiche Werte = gleiche Antwort, nichts doppelt.
- **Gruppenschluessel** (32 Hex-Zeichen) steckt im Einladungslink und gibt Lesen und Schreiben. Wer ihn
  weitergibt, gibt Schreibrechte weiter.
- **Admin-Token** bekommt nur, wer die Gruppe anlegt. Er erlaubt Loeschen und Schluessel erneuern.
- Beide werden nur als SHA-256 gespeichert; verlorene Werte lassen sich nicht wiederherstellen.
- **Schluessel erneuern** sperrt alle alten Links (404); die Daten bleiben. Danach den neuen Link verteilen.

## Limits

20 Aenderungen je Anfrage, 16 KB je Payload, 50 Boegen je Gruppe, 100 Spiele je Bogen, 6000 Eintraege je
Gruppe (inkl. geloeschter), 20000 Aenderungen im Protokoll je Gruppe, 256 KB je Anfrage, 500 Aenderungen je
Pull (danach `hasMore`), 300 Anfragen je Minute und IP (IPv6 je /64), 60 neue Gruppen je Stunde und IP
(`create_per_hour` in `config.php`). Die Limits gelten auch beim Wiederherstellen und Verschieben von Eintraegen.
Payloads kommen exakt zurueck, wie sie gesendet wurden (auch leere Objekte).

## Web-App (GitHub Pages)

Die API sendet CORS-Header fuer die Herkuenfte in `cors_origins` (Standard:
`https://thomasthiessenhusen.github.io` und `http://localhost:8081`) und beantwortet Preflight-Anfragen
ohne Datenbankzugriff. Die Landingpage bietet "Im Browser oeffnen":
`https://thomasthiessenhusen.github.io/doppelkopf-schreiber/#join=<schluessel>`. Das Fragment erreicht die
Server von GitHub nicht; die Web-App wertet es im Folgeplan aus.

## Hosting-Spike (abgeschlossen)

**Go** am 2026-12-15 (Workflow-Lauf 49532656492, 4 von 4 gruen): HTTPS, PHP 8.4, PDO zu MariaDB,
Header `X-Admin-Token` kommt an, Rewrite `/api/v1/*`, 20 parallele Zaehler-Aufrufe lueckenlos.
`spike.php` ist aus dem Repo entfernt und muss auch auf dem Server geloescht sein (ein Test prueft 404).

## Lasttest (Task 1, Step 7)

**Bestanden** am 2026-12-15 (Workflow-Lauf 49595873161): 5 Clients, 5 Minuten, je eine Anfrage alle 3 s
(jede 10. ein Push), von einer IP.

| Anfragen | Fehler | p50 | p95 | Maximum |
|---|---|---|---|---|
| 501 | 0 (0 %) | 131 ms | 149 ms | 502 ms |

Strato drosselt bei dieser Last nicht; ein Polling-Intervall von 3 s ist damit fuer den App-Client tragbar.
Gemessen von einem GitHub-Runner (Rechenzentrum); Mobilfunk addiert eigene Latenz.

# Sync-Server (mein-naechster-urlaub.de, Strato Hosting Starter)

Design: [specs/2026-12-10-gruppen-sync-design.md](superpowers/specs/2026-12-10-gruppen-sync-design.md) ·
Plan: [plans/2026-12-10-gruppen-sync-server.md](superpowers/plans/2026-12-10-gruppen-sync-server.md)

## Spike (Task 1): so gehst du vor

1. Im Strato-Kundenbereich: PHP 8.4 fuer die Domain waehlen und eine MariaDB-Datenbank anlegen.
   Host, DB-Name, Benutzer und Passwort notieren. **Nicht** ins Repo und nicht in den Chat.
2. Lokal `server/config.php` anlegen (ist gitignored):

   ```php
   <?php
   return ['host' => '...', 'name' => '...', 'user' => '...', 'pass' => '...',
           'spike_secret' => '<langer Zufallswert>'];
   ```

3. Per SFTP den **Inhalt** von `server/public/` in den Webroot der Domain hochladen
   (inkl. `.htaccess`, `spike.php`, `api/`). `config.php` eine Ebene ueber den Webroot legen;
   geht das nicht, in den Webroot selbst (die `.htaccess` sperrt sie dort).
4. Im Browser ohne Header muss `https://mein-naechster-urlaub.de/spike.php?action=info` jetzt `403` liefern (Schutz greift).
5. Vertragstest ausfuehren (PowerShell):

   ```powershell
   $env:SYNC_BASE_URL='https://mein-naechster-urlaub.de'; $env:SYNC_SPIKE_SECRET='<spike_secret>'; npx jest syncServer
   ```

`spike.php` ist nur mit dem Header `X-Spike-Secret` erreichbar (sonst 403). Nach dem Spike die Datei vom Server loeschen (Task 6 entfernt sie auch aus dem Repo).

Go, wenn alle vier Spike-Tests gruen sind. Sonst stoppen und klaeren.

## Hosting-Einrichtung (Stand 2026-12-15)

- Ziel der Domain `mein-naechster-urlaub.de` im Strato-Kundenbereich: Ordner `/spike`
  (vorher `/STRATO-apps/wordpress_01/app`, die Standard-WordPress-Installation; deren Dateien liegen noch dort, ohne Ziel).
- Webroot `/spike/` enthaelt den Inhalt von `server/public/`; `config.php` liegt im Hauptverzeichnis daneben.
- SSL-Zertifikat des Pakets gilt fuer die Hauptdomain (SSL Labs: Note A, IPv4 und IPv6). Einer Subdomain liess es sich
  nicht zuweisen, daher keine Subdomain.
- Gepruefte Antwort: `https://mein-naechster-urlaub.de/spike.php?action=info` ohne Header -> `{"error":"forbidden"}`.
- Das Firmennetz sperrt die Domain (Kategorie "parked", HTTPS wird abgebrochen): Tests von ausserhalb ausfuehren,
  z. B. auf dem Mac.

## Spike-Ergebnis

**Go** (2026-12-15). Vertragstests per Workflow `.github/workflows/sync-spike.yml` (GitHub Actions, ausserhalb des
Firmennetzes), Lauf 49532656492, 4 von 4 gruen:

- HTTPS, PHP 8.4, PDO-Verbindung zu MariaDB, Header `X-Admin-Token` kommt an
- `spike.php` ohne Geheimnis -> 403 ohne Details
- Rewrite `/api/v1/*` erreicht `api/v1/index.php`
- 20 parallele Zaehler-Aufrufe -> 20 verschiedene, lueckenlose Werte

Offen aus Task 1: Messung der Request-Limits (Step 7, 5 Minuten Dauerlast).

Erneut ausfuehren: `gh workflow run sync-spike.yml` (Repo-Secret `SYNC_SPIKE_SECRET` = `spike_secret` aus `config.php`).

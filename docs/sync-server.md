# Sync-Server (mein-naechster-urlaub.de, Strato Hosting Starter)

Design: [specs/2026-12-10-gruppen-sync-design.md](superpowers/specs/2026-12-10-gruppen-sync-design.md) ·
Plan: [plans/2026-12-10-gruppen-sync-server.md](superpowers/plans/2026-12-10-gruppen-sync-server.md)

## Spike (Task 1): so gehst du vor

1. Im Strato-Kundenbereich: PHP 8.4 fuer die Domain waehlen und eine MariaDB-Datenbank anlegen.
   Host, DB-Name, Benutzer und Passwort notieren. **Nicht** ins Repo und nicht in den Chat.
2. Lokal `server/config.php` anlegen (ist gitignored):

   ```php
   <?php
   return ['host' => '...', 'name' => '...', 'user' => '...', 'pass' => '...'];
   ```

3. Per SFTP den **Inhalt** von `server/public/` in den Webroot der Domain hochladen
   (inkl. `.htaccess`, `spike.php`, `api/`). `config.php` eine Ebene ueber den Webroot legen;
   geht das nicht, in den Webroot selbst (die `.htaccess` sperrt sie dort).
4. Im Browser pruefen: `https://mein-naechster-urlaub.de/spike.php?action=info`.
5. Vertragstest ausfuehren (PowerShell):

   ```powershell
   $env:SYNC_BASE_URL='https://mein-naechster-urlaub.de'; npx jest syncServer
   ```

Go, wenn alle drei Spike-Tests gruen sind. Sonst stoppen und klaeren.

## Spike-Ergebnis

_noch nicht ausgefuehrt_

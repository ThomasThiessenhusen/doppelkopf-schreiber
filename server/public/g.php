<?php
// Landingpage fuer Einladungslinks /g/<schluessel> (Rewrite in .htaccess).
// Liest keine Daten: kein Gruppenname, keine Spieler. Der Schluessel wird nur angezeigt.
declare(strict_types=1);

ini_set('display_errors', '0');

$key = $_GET['key'] ?? '';
$valid = is_string($key) && preg_match('/^[0-9a-f]{32}$/', $key) === 1;

$config = [];
$configPath = __DIR__ . '/../config.php';
if (is_file($configPath)) {
    $loaded = require $configPath;
    $config = is_array($loaded) ? $loaded : [];
}
$publicBase = rtrim((string) ($config['public_base_url'] ?? 'https://mein-naechster-urlaub.de'), '/');
$webApp = (string) ($config['web_app_url'] ?? 'https://thomasthiessenhusen.github.io/doppelkopf-schreiber/');

header('Content-Type: text/html; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');
header('X-Frame-Options: DENY');
// Der Schluessel steht in der URL: nie als Referrer an andere Seiten weitergeben.
header('Referrer-Policy: no-referrer');
header("Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'");

$h = static fn (string $s): string => htmlspecialchars($s, ENT_QUOTES | ENT_HTML5, 'UTF-8');

if (!$valid) {
    http_response_code(404);
    echo '<!DOCTYPE html><html lang="de"><head><meta charset="utf-8"><meta name="robots" content="noindex, nofollow">'
        . '<meta name="viewport" content="width=device-width, initial-scale=1"><title>Link ungültig</title></head>'
        . '<body style="font-family:system-ui,sans-serif;max-width:32rem;margin:2rem auto;padding:0 1rem">'
        . '<h1>Link ungültig</h1><p>Dieser Einladungslink ist unvollständig oder falsch. '
        . 'Bitte lass dir den Link noch einmal schicken.</p></body></html>';
    exit;
}

$link = $publicBase . '/g/' . $key;
$webLink = $webApp . '#join=' . $key;
?>
<!DOCTYPE html>
<html lang="de">
<head>
  <meta charset="utf-8">
  <meta name="robots" content="noindex, nofollow">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Einladung zu einer Bockzettel-Gruppe</title>
  <style>
    body { font-family: system-ui, sans-serif; max-width: 32rem; margin: 2rem auto; padding: 0 1rem; line-height: 1.5; color: #1c1b1f; }
    h1 { font-size: 1.5rem; }
    ol { padding-left: 1.25rem; }
    .link { display: block; word-break: break-all; background: #f3eff4; border-radius: .5rem; padding: .75rem; font-family: ui-monospace, monospace; }
    .actions { display: flex; flex-wrap: wrap; gap: .75rem; margin-top: 1rem; }
    .btn { border: 0; border-radius: 1.25rem; padding: .6rem 1.25rem; font-size: 1rem; cursor: pointer; text-decoration: none; }
    .primary { background: #6750a4; color: #fff; }
    .secondary { background: #e8def8; color: #1d192b; }
    .hint { color: #49454f; font-size: .9rem; }
  </style>
</head>
<body>
  <h1>Du wurdest zu einer Bockzettel-Gruppe eingeladen</h1>
  <p>So trittst du bei:</p>
  <ol>
    <li>Bockzettel-App öffnen</li>
    <li>„Gruppe beitreten“ wählen</li>
    <li>Diesen Link einfügen:</li>
  </ol>
  <code class="link" id="link"><?= $h($link) ?></code>
  <div class="actions">
    <button class="btn primary" id="copy" type="button">Link kopieren</button>
    <a class="btn secondary" href="<?= $h($webLink) ?>" rel="noreferrer">Im Browser öffnen</a>
  </div>
  <p class="hint" id="status" aria-live="polite"></p>
  <p class="hint">Keine App installiert? „Im Browser öffnen“ startet Bockzettel als Web-App und tritt der Gruppe dort bei.
    Wer diesen Link hat, kann die Gruppe sehen und ändern. Gib ihn nur an Mitspielende weiter.</p>
  <script>
    document.getElementById('copy').addEventListener('click', function () {
      var text = document.getElementById('link').textContent;
      var status = document.getElementById('status');
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(function () { status.textContent = 'Link kopiert.'; },
          function () { status.textContent = 'Bitte den Link oben markieren und kopieren.'; });
      } else {
        status.textContent = 'Bitte den Link oben markieren und kopieren.';
      }
    });
  </script>
</body>
</html>

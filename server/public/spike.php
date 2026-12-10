<?php
// Hosting-Spike (Task 1) — wird in Task 6 entfernt.
declare(strict_types=1);
ini_set('display_errors', '0');
header('Content-Type: application/json; charset=utf-8');

function out(int $status, array $body): never
{
    http_response_code($status);
    echo json_encode($body);
    exit;
}

function loadConfig(): array
{
    foreach ([__DIR__ . '/../config.php', __DIR__ . '/config.php'] as $path) {
        if (is_file($path)) {
            return require $path;
        }
    }
    out(500, ['error' => 'config_missing']);
}

// Zugriffsschutz: nur mit Geheimnis aus config.php ('spike_secret'), Header X-Spike-Secret.
$config = loadConfig();
$secret = (string) ($config['spike_secret'] ?? '');
$given = (string) ($_SERVER['HTTP_X_SPIKE_SECRET'] ?? '');
if ($secret === '' || !hash_equals($secret, $given)) {
    out(403, ['error' => 'forbidden']);
}

$action = $_GET['action'] ?? 'info';

if ($action === 'info') {
    $dbOk = false;
    $dbVersion = null;
    try {
        $c = loadConfig();
        $pdo = new PDO(
            "mysql:host={$c['host']};dbname={$c['name']};charset=utf8mb4",
            $c['user'],
            $c['pass'],
            [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]
        );
        $dbVersion = (string) $pdo->query('SELECT VERSION()')->fetchColumn();
        $dbOk = true;
    } catch (Throwable $e) {
        $dbOk = false;
    }
    out(200, [
        'phpVersion' => PHP_VERSION,
        'pdoMariaDbOk' => $dbOk,
        'dbVersion' => $dbVersion,
        'headerSeen' => $_SERVER['HTTP_X_ADMIN_TOKEN'] ?? null,
        'https' => ($_SERVER['HTTPS'] ?? '') !== '' && $_SERVER['HTTPS'] !== 'off',
    ]);
}

if ($action === 'counter') {
    $c = loadConfig();
    $pdo = new PDO(
        "mysql:host={$c['host']};dbname={$c['name']};charset=utf8mb4",
        $c['user'],
        $c['pass'],
        [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]
    );
    $pdo->exec('CREATE TABLE IF NOT EXISTS spike_counter (id INT PRIMARY KEY, n INT NOT NULL) ENGINE=InnoDB');
    $pdo->exec('INSERT IGNORE INTO spike_counter (id, n) VALUES (1, 0)');
    $pdo->beginTransaction();
    $pdo->exec('UPDATE spike_counter SET n = n + 1 WHERE id = 1');
    $n = (int) $pdo->query('SELECT n FROM spike_counter WHERE id = 1')->fetchColumn();
    $pdo->commit();
    out(200, ['n' => $n]);
}

out(400, ['error' => 'unknown_action']);

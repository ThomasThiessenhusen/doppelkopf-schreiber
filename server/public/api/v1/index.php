<?php
// Sync-API v1: Router und JSON-Helfer. Die .htaccess leitet /api/v1/<route> hierher (?route=<route>).
declare(strict_types=1);

ini_set('display_errors', '0');
error_reporting(E_ALL);

const MAX_BODY_BYTES = 262144; // 256 KB

/** Quellcode liegt ausserhalb des Webroots: <Hauptverzeichnis>/src (im Repo: server/src). */
const SRC_DIR = __DIR__ . '/../../../src';

final class HttpError extends RuntimeException
{
    /** @param array<string,mixed> $extra zusaetzliche Felder im JSON-Fehler, z. B. ['index' => 0] */
    public function __construct(
        public readonly int $status,
        public readonly string $error,
        public readonly array $extra = [],
    ) {
        parent::__construct($error);
    }
}

require_once SRC_DIR . '/Db.php';
require_once SRC_DIR . '/Groups.php';
require_once SRC_DIR . '/Changes.php';
require_once SRC_DIR . '/RateLimit.php';

function jsonOut(int $status, array $body): never
{
    if (!headers_sent()) {
        http_response_code($status);
        header('Content-Type: application/json; charset=utf-8');
        header('Cache-Control: no-store');
        header('X-Content-Type-Options: nosniff');
    }
    echo json_encode($body, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

/** Antwort ohne Inhalt (204). */
function noContent(): never
{
    if (!headers_sent()) {
        http_response_code(204);
        header('Cache-Control: no-store');
    }
    exit;
}

/** Header X-Admin-Token; nach dem Rewrite setzt Apache ihn ggf. mit Praefix REDIRECT_. */
function adminToken(): ?string
{
    foreach (['HTTP_X_ADMIN_TOKEN', 'REDIRECT_HTTP_X_ADMIN_TOKEN'] as $name) {
        $v = $_SERVER[$name] ?? null;
        if (is_string($v) && $v !== '') {
            return $v;
        }
    }
    return null;
}

/**
 * CORS fuer die Web-App (GitHub Pages, lokale Entwicklung). Nur erlaubte Herkuenfte bekommen
 * Access-Control-Allow-Origin; Preflight (OPTIONS) wird ohne DB-Zugriff mit 204 beantwortet.
 */
function applyCors(string $method): void
{
    header('Vary: Origin');
    $origin = $_SERVER['HTTP_ORIGIN'] ?? null;
    $allowed = Db::setting('cors_origins', ['https://thomasthiessenhusen.github.io', 'http://localhost:8081']);
    if (is_string($origin) && is_array($allowed) && in_array($origin, $allowed, true)) {
        header('Access-Control-Allow-Origin: ' . $origin);
        header('Access-Control-Expose-Headers: Retry-After');
        if ($method === 'OPTIONS') {
            header('Access-Control-Allow-Methods: GET, POST, DELETE, OPTIONS');
            header('Access-Control-Allow-Headers: Content-Type, X-Admin-Token');
            header('Access-Control-Max-Age: 600');
        }
    }
    if ($method === 'OPTIONS') {
        noContent();
    }
}

/**
 * Liest den JSON-Body. 413 bei > 256 KB, 400 bei ungueltigem JSON.
 * Objekte bleiben unterhalb der obersten Ebene stdClass, damit `{}` nicht zu `[]` wird
 * (Payloads kommen exakt so zurueck, wie sie gesendet wurden).
 */
function readJsonBody(): array
{
    $declared = (int) ($_SERVER['CONTENT_LENGTH'] ?? 0);
    if ($declared > MAX_BODY_BYTES) {
        throw new HttpError(413, 'payload_too_large');
    }
    $raw = file_get_contents('php://input', false, null, 0, MAX_BODY_BYTES + 1);
    if ($raw === false) {
        throw new HttpError(400, 'invalid_json');
    }
    if (strlen($raw) > MAX_BODY_BYTES) {
        throw new HttpError(413, 'payload_too_large');
    }
    try {
        $data = json_decode($raw, false, 64, JSON_THROW_ON_ERROR);
    } catch (JsonException) {
        throw new HttpError(400, 'invalid_json');
    }
    if ($data instanceof stdClass) {
        return (array) $data;
    }
    if (!is_array($data)) {
        throw new HttpError(400, 'invalid_json');
    }
    return $data;
}

/**
 * Routing-Tabelle: [Methode, Regex ueber den Pfad nach /api/v1/, Handler(array $params): never].
 *
 * @return list<array{0:string,1:string,2:callable}>
 */
function routes(): array
{
    $changesPath = '#^groups/([0-9a-f]{32})/changes$#';
    return [
        ['DELETE', '#^groups/([0-9a-f]{32})$#', static function (array $p): never {
            $group = Groups::resolve($p[1]);
            Groups::requireAdmin($group, adminToken());
            Groups::delete($group['id']);
            noContent();
        }],
        ['POST', '#^groups/([0-9a-f]{32})/rotate$#', static function (array $p): never {
            $b = readJsonBody();
            $newKey = $b['groupKey'] ?? null;
            if (!is_string($newKey)) {
                throw new HttpError(400, 'invalid_request');
            }
            jsonOut(200, ['groupKey' => Groups::rotate($p[1], $newKey, adminToken())]);
        }],
        ['POST', '#^groups$#', static function (): never {
            RateLimit::checkCreate((string) ($_SERVER['REMOTE_ADDR'] ?? ''));
            $b = readJsonBody();
            $s = static fn (string $f): string => is_string($b[$f] ?? null)
                ? $b[$f]
                : throw new HttpError(400, 'invalid_request');
            jsonOut(201, Groups::create($s('groupKey'), $s('adminToken'), $s('name'), $s('deviceName'), $b['initial'] ?? []));
        }],
        ['POST', $changesPath, static function (array $p): never {
            $group = Groups::resolve($p[1]);
            $b = readJsonBody();
            jsonOut(200, Changes::push($group['id'], $b['changes'] ?? null));
        }],
        ['GET', $changesPath, static function (array $p): never {
            $group = Groups::resolve($p[1]);
            $after = $_GET['after'] ?? '0';
            if (!is_string($after) || preg_match('/^\d{1,15}$/', $after) !== 1) {
                throw new HttpError(400, 'invalid_request');
            }
            $limit = $_GET['limit'] ?? (string) Changes::MAX_PULL;
            if (!is_string($limit) || preg_match('/^\d{1,3}$/', $limit) !== 1 || (int) $limit < 1 || (int) $limit > Changes::MAX_PULL) {
                throw new HttpError(400, 'invalid_request');
            }
            jsonOut(200, Changes::pull($group['id'], (int) $after, (int) $limit));
        }],
    ];
}

function route(string $method, string $path): never
{
    $pathMatched = false;
    foreach (routes() as [$m, $pattern, $handler]) {
        if (preg_match($pattern, $path, $params) !== 1) {
            continue;
        }
        $pathMatched = true;
        if ($m === $method) {
            $handler($params);
        }
    }
    if ($pathMatched) {
        throw new HttpError(405, 'method_not_allowed');
    }
    throw new HttpError(404, 'not_found');
}

// PHP-Warnungen werden zu Exceptions, damit nie PHP-Text im Body landet.
set_error_handler(static function (int $severity, string $message, string $file, int $line): bool {
    throw new ErrorException($message, 0, $severity, $file, $line);
});

set_exception_handler(static function (Throwable $e): void {
    if ($e instanceof HttpError) {
        if ($e->status === 429 && !headers_sent()) {
            header('Retry-After: 60');
        }
        jsonOut($e->status, ['error' => $e->error] + $e->extra);
    }
    error_log('sync-api: ' . $e::class . ': ' . $e->getMessage() . ' @ ' . $e->getFile() . ':' . $e->getLine());
    jsonOut(500, ['error' => 'server_error']);
});

register_shutdown_function(static function (): void {
    $err = error_get_last();
    if ($err !== null && in_array($err['type'], [E_ERROR, E_PARSE, E_CORE_ERROR, E_COMPILE_ERROR], true)) {
        error_log('sync-api fatal: ' . $err['message'] . ' @ ' . $err['file'] . ':' . $err['line']);
        if (!headers_sent()) {
            while (ob_get_level() > 0) {
                ob_end_clean();
            }
            http_response_code(500);
            header('Content-Type: application/json; charset=utf-8');
            echo json_encode(['error' => 'server_error']);
        }
    }
});

ob_start();
$method = strtoupper((string) ($_SERVER['REQUEST_METHOD'] ?? 'GET'));
$path = trim(is_string($_GET['route'] ?? null) ? $_GET['route'] : '', '/');
applyCors($method);
RateLimit::check((string) ($_SERVER['REMOTE_ADDR'] ?? ''));
route($method, $path);

<?php
declare(strict_types=1);

/** PDO-Verbindung zur MariaDB; Zugangsdaten aus config.php (eine Ebene ueber src/ bzw. dem Webroot). */
final class Db
{
    private static ?PDO $pdo = null;

    public static function pdo(): PDO
    {
        if (self::$pdo === null) {
            $c = self::config();
            self::$pdo = new PDO(
                "mysql:host={$c['host']};dbname={$c['name']};charset=utf8mb4",
                (string) $c['user'],
                (string) $c['pass'],
                [
                    PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
                    PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
                    PDO::ATTR_EMULATE_PREPARES => false,
                ]
            );
        }
        return self::$pdo;
    }

    /** Schluessel fuer das Hashen von IPs: 'ip_salt' aus config.php, sonst das DB-Passwort (nie im Repo). */
    public static function ipHashKey(): string
    {
        $c = self::config();
        $salt = $c['ip_salt'] ?? '';
        return is_string($salt) && $salt !== '' ? $salt : (string) $c['pass'];
    }

    /** Optionaler Eintrag aus config.php (z. B. cors_origins), sonst $default. */
    public static function setting(string $name, mixed $default): mixed
    {
        return self::config()[$name] ?? $default;
    }

    /** @return array{host:string,name:string,user:string,pass:string,ip_salt?:string} */
    private static function config(): array
    {
        $path = __DIR__ . '/../config.php';
        if (!is_file($path)) {
            throw new RuntimeException('config.php fehlt');
        }
        $c = require $path;
        if (!is_array($c) || !isset($c['host'], $c['name'], $c['user'], $c['pass'])) {
            throw new RuntimeException('config.php unvollstaendig');
        }
        return $c;
    }
}

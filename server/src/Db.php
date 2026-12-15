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

    /** @return array{host:string,name:string,user:string,pass:string} */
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

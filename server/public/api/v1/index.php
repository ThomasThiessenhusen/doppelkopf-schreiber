<?php
// Spike-Stub (Task 1): beweist, dass der Rewrite /api/v1/* hier ankommt. Task 2 ersetzt die Datei.
declare(strict_types=1);
ini_set('display_errors', '0');
header('Content-Type: application/json; charset=utf-8');
echo json_encode(['rewrite' => true, 'path' => $_GET['route'] ?? null]);

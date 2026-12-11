<?php
declare(strict_types=1);
// Test-only database helper for tests/acceptance.mjs. Refuses anything but a disposable lumora_test_ database.
if (PHP_SAPI !== 'cli') { http_response_code(404); exit; }
require dirname(__DIR__) . '/bootstrap.php';
if (!preg_match('/^lumora_test_[a-f0-9]{12}$/', $config['db']['database'])) {
    throw new RuntimeException('Acceptance tests require a disposable lumora_test_<12 hex digits> database.');
}
$db = App\Core\Database::getConnection();
$mode = $argv[1] ?? '';
$sql = $argv[2] ?? '';
if ($mode === 'exec') {
    $db->exec($sql);
    echo json_encode(['id' => (int)$db->lastInsertId()]);
} elseif ($mode === 'rows') {
    echo json_encode($db->query($sql)->fetchAll(PDO::FETCH_ASSOC));
} elseif ($mode === 'value') {
    echo json_encode($db->query($sql)->fetchColumn());
} else {
    throw new RuntimeException('Use exec, rows or value.');
}

<?php
declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

$root = dirname(__DIR__);
$dbName = 'lumora_test_coverage';
putenv("DB_NAME={$dbName}");
$_ENV['DB_NAME'] = $dbName;
$_SERVER['DB_NAME'] = $dbName;

require $root . '/bootstrap.php';

$dbConfig = $config['db'];
$pdo = new PDO(
    "mysql:host={$dbConfig['host']};port={$dbConfig['port']};charset=utf8mb4",
    $dbConfig['username'],
    $dbConfig['password'],
    [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]
);
$pdo->exec('CREATE DATABASE IF NOT EXISTS `lumora_test_coverage` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
$pdo->exec('USE `lumora_test_coverage`');
$pdo->exec((string)file_get_contents($root . '/database/schema.sql'));

$targetFile = realpath($root . '/app/Services/AuthService.php');

try {
    \pcov\start();

    $auth = new \App\Services\AuthService();
    $email = 'throttle-cov@example.test';
    $password = bin2hex(random_bytes(12));
    $wrongPassword = bin2hex(random_bytes(12));

    $reg = $auth->register([
        'name' => 'Coverage User',
        'email' => $email,
        'password' => $password,
        'contact' => '01012345678',
    ]);
    if (!$reg['success']) {
        throw new RuntimeException('Expected registration to succeed.');
    }

    for ($i = 0; $i < 5; $i++) {
        $fail = $auth->authenticate($email, $wrongPassword);
        if ($fail['success']) {
            throw new RuntimeException('Expected wrong password to fail.');
        }
    }

    $freshAuth = new \App\Services\AuthService();
    $locked = $freshAuth->authenticate($email, $password);
    if ($locked['success'] || !str_contains($locked['error'], '5 minutes')) {
        throw new RuntimeException('Expected fresh instance/session to remain locked.');
    }

    $pdo->prepare('UPDATE login_attempts SET locked_until = :past WHERE email = :email')
        ->execute(['past' => time() - 10, 'email' => $email]);

    $unlocked = $freshAuth->authenticate($email, $password);
    if (!$unlocked['success']) {
        throw new RuntimeException('Expected expired lock to reset and authenticate.');
    }

    \pcov\stop();

    $coverage = \pcov\collect(\pcov\inclusive, $targetFile ? [$targetFile] : []);
    $lines = $targetFile && isset($coverage[$targetFile]) ? $coverage[$targetFile] : [];
    ksort($lines);

    $xml = "<coverage version=\"1\">\n  <file path=\"app/Services/AuthService.php\">\n";
    foreach ($lines as $line => $status) {
        $covered = $status > 0 ? 'true' : 'false';
        $xml .= "    <lineToCover lineNumber=\"{$line}\" covered=\"{$covered}\"/>\n";
    }
    $xml .= "  </file>\n</coverage>\n";
    file_put_contents($root . '/coverage.xml', $xml);
} finally {
    $pdo->exec('DROP DATABASE IF EXISTS `lumora_test_coverage`');
}

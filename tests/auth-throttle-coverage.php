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

$authFile = realpath($root . '/app/Services/AuthService.php');
$cartServiceFile = realpath($root . '/app/Services/CartService.php');
$cartRepoFile = realpath($root . '/app/Repositories/CartRepository.php');
$targets = array_values(array_filter([$authFile, $cartServiceFile, $cartRepoFile]));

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
    $userId = (int)$reg['user']['id'];

    for ($i = 0; $i < 5; $i++) {
        $auth->authenticate($email, $wrongPassword);
    }
    $auth->authenticate($email, $password);
    $pdo->prepare('UPDATE login_attempts SET locked_until = :past WHERE email = :email')
        ->execute(['past' => time() - 10, 'email' => $email]);
    $auth->authenticate($email, $password);

    $pdo->exec("INSERT INTO products (category_id, name, slug, price, stock_qty, status) VALUES (1, 'Bulk Art', 'bulk-art', 100, 2000, 'Active')");
    $bulkId = (int)$pdo->lastInsertId();
    $pdo->exec("INSERT INTO products (category_id, name, slug, price, stock_qty, status) VALUES (1, 'New Art', 'new-art', 100, 5, 'Active')");
    $newId = (int)$pdo->lastInsertId();
    $pdo->exec("INSERT INTO product_variants (product_id, sku, price, stock_qty) VALUES ({$newId}, 'NEW-VAR', 120, 4)");
    $variantId = (int)$pdo->lastInsertId();

    $cartService = new \App\Services\CartService();
    $cartService->syncGuestCartToUser('missing-session', $userId);
    $cartService->addToCart($userId, null, $bulkId, null, 600);
    $cartService->addToCart(null, 'guest-sess', $bulkId, null, 600);
    $cartService->addToCart(null, 'guest-sess', $newId, $variantId, 2);

    $_SESSION = [];
    $cartService->syncGuestCartToUser('guest-sess', $userId);
    if ((\App\Core\Session::get('flash_error') ?? '') === '') {
        throw new RuntimeException('Expected overflow feedback in session.');
    }

    $pdo->exec("UPDATE products SET stock_qty = 0 WHERE id = {$bulkId}");
    $cartRepo = new \App\Repositories\CartRepository();
    $zeroGuestCartId = $cartRepo->create(null, 'zero-sess');
    $cartRepo->insertItem($zeroGuestCartId, $bulkId, null, 1);
    $cartService->syncGuestCartToUser('zero-sess', $userId);

    \pcov\stop();

    $coverage = \pcov\collect(\pcov\inclusive, $targets);
    $pathMap = [
        $authFile => 'app/Services/AuthService.php',
        $cartServiceFile => 'app/Services/CartService.php',
        $cartRepoFile => 'app/Repositories/CartRepository.php',
    ];

    $xml = "<coverage version=\"1\">\n";
    foreach ($pathMap as $realPath => $relPath) {
        if (!$realPath || !isset($coverage[$realPath])) {
            continue;
        }
        $lines = $coverage[$realPath];
        ksort($lines);
        $xml .= "  <file path=\"{$relPath}\">\n";
        foreach ($lines as $line => $status) {
            $covered = $status > 0 ? 'true' : 'false';
            $xml .= "    <lineToCover lineNumber=\"{$line}\" covered=\"{$covered}\"/>\n";
        }
        $xml .= "  </file>\n";
    }
    $xml .= "</coverage>\n";
    file_put_contents($root . '/coverage.xml', $xml);
} finally {
    $pdo->exec('DROP DATABASE IF EXISTS `lumora_test_coverage`');
}

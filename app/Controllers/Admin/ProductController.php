<?php
declare(strict_types=1);

namespace App\Controllers\Admin;

use App\Core\Controller;
use App\Core\Request;
use App\Core\Session;
use App\Core\Database;
use App\Services\UploadService;
use PDO;

class ProductController extends Controller {
    private Request $request;
    private PDO $db;

    public function __construct() {
        $this->request = new Request();
        $this->db = Database::getConnection();

        // Enforce RBAC
        $roleId = Session::get('user_role') ? (int)Session::get('user_role') : null;
        if ($roleId !== 1) {
            header('Location: /login');
            exit();
        }
    }

    /**
     * Render product inventory
     */
    public function index(): void {
        $stmt = $this->db->query("SELECT p.*, c.name as category_name FROM products p JOIN categories c ON c.id = p.category_id WHERE p.deleted_at IS NULL ORDER BY p.created_at DESC");
        $products = $stmt->fetchAll();

        $this->render('admin/products/index', [
            'products' => $products,
            'error' => Session::get('flash_error'),
            'success' => Session::get('flash_success')
        ]);
        Session::remove('flash_error');
        Session::remove('flash_success');
    }

    /**
     * Show the empty product form
     */
    public function create(): void {
        $this->renderForm(null, $this->emptyProduct(), [], []);
    }

    /**
     * Create a product from the submitted form
     */
    public function store(): void {
        if (!$this->request->validateCsrf()) {
            Session::set('flash_error', 'CSRF verification failed.');
            header('Location: /admin/products');
            exit();
        }

        [$data, $errors] = $this->validateProduct($this->request->getBody(), null);
        if ($errors) {
            $this->renderForm(null, $data, [], $errors);
            return;
        }

        $stmt = $this->db->prepare("
            INSERT INTO products (category_id, name, slug, short_description, description, price, sale_price, sku, stock_qty, status)
            VALUES (:category_id, :name, :slug, :short_description, :description, :price, :sale_price, :sku, :stock_qty, :status)
        ");
        $stmt->execute($data);
        $productId = (int)$this->db->lastInsertId();

        Session::set('flash_success', "Product '{$data['name']}' created. Add gallery images below.");
        header('Location: /admin/products/edit?id=' . $productId);
        exit();
    }

    /**
     * Show the edit form with the product's gallery
     */
    public function edit(): void {
        $product = $this->findProduct((int)($this->request->getBody()['id'] ?? 0));
        if (!$product) {
            Session::set('flash_error', 'Product record not found.');
            header('Location: /admin/products');
            exit();
        }
        $this->renderForm((int)$product['id'], $product, $this->gallery((int)$product['id']), []);
    }

    /**
     * Save changes to an existing product
     */
    public function update(): void {
        if (!$this->request->validateCsrf()) {
            Session::set('flash_error', 'CSRF verification failed.');
            header('Location: /admin/products');
            exit();
        }

        $input = $this->request->getBody();
        $product = $this->findProduct((int)($input['product_id'] ?? 0));
        if (!$product) {
            Session::set('flash_error', 'Product record not found.');
            header('Location: /admin/products');
            exit();
        }
        $productId = (int)$product['id'];

        [$data, $errors] = $this->validateProduct($input, $productId);
        if ($errors) {
            $this->renderForm($productId, $data, $this->gallery($productId), $errors);
            return;
        }

        $data['id'] = $productId;
        $stmt = $this->db->prepare("
            UPDATE products SET category_id = :category_id, name = :name, slug = :slug,
                short_description = :short_description, description = :description, price = :price,
                sale_price = :sale_price, sku = :sku, stock_qty = :stock_qty, status = :status
            WHERE id = :id AND deleted_at IS NULL
        ");
        $stmt->execute($data);

        Session::set('flash_success', 'Product changes saved.');
        header('Location: /admin/products/edit?id=' . $productId);
        exit();
    }

    /**
     * Add one image to the end of a product's gallery
     */
    public function galleryUpload(): void {
        $productId = $this->galleryGuard();

        $file = $_FILES['gallery_image'] ?? null;
        if (!is_array($file) || !isset($file['error']) || is_array($file['error']) || $file['error'] === UPLOAD_ERR_NO_FILE) {
            $this->backToEdit($productId, 'flash_error', 'Choose an image to upload.');
            return;
        }
        if ($file['error'] === UPLOAD_ERR_INI_SIZE || $file['error'] === UPLOAD_ERR_FORM_SIZE) {
            $this->backToEdit($productId, 'flash_error', 'File exceeds maximum size limits of 5MB.');
            return;
        }

        try {
            $fileName = (new UploadService())->uploadImage($file, 'public/img');
        } catch (\Throwable $e) {
            $this->backToEdit($productId, 'flash_error', $e->getMessage());
            return;
        }
        if ($fileName === null) {
            $this->backToEdit($productId, 'flash_error', 'The image could not be uploaded. Please try again.');
            return;
        }

        $this->normalizeGallery($productId);
        $next = $this->db->prepare('SELECT COUNT(*) FROM product_gallery WHERE product_id = :id');
        $next->execute(['id' => $productId]);
        $stmt = $this->db->prepare('INSERT INTO product_gallery (product_id, image_path, display_order) VALUES (:product_id, :image_path, :display_order)');
        $stmt->execute(['product_id' => $productId, 'image_path' => $fileName, 'display_order' => (int)$next->fetchColumn()]);

        $this->backToEdit($productId, 'flash_success', 'Gallery image added.');

        return;
    }

    /**
     * Move a gallery image one place up or down
     */
    public function galleryMove(): void {
        $productId = $this->galleryGuard();
        $input = $this->request->getBody();
        $imageId = (int)($input['image_id'] ?? 0);
        $direction = ($input['direction'] ?? '') === 'up' ? -1 : 1;

        $this->normalizeGallery($productId);
        $ids = array_map('intval', array_column($this->gallery($productId), 'id'));
        $pos = array_search($imageId, $ids, true);
        if ($pos === false) {
            $this->backToEdit($productId, 'flash_error', 'Gallery image not found.');
            return;
        }
        $target = $pos + $direction;
        if ($target >= 0 && $target < count($ids)) {
            $swap = $this->db->prepare('UPDATE product_gallery SET display_order = :ord WHERE id = :id AND product_id = :product_id');
            $this->db->beginTransaction();
            $swap->execute(['ord' => $target, 'id' => $ids[$pos], 'product_id' => $productId]);
            $swap->execute(['ord' => $pos, 'id' => $ids[$target], 'product_id' => $productId]);
            $this->db->commit();
        }

        $this->backToEdit($productId, 'flash_success', 'Gallery order updated.');

        return;
    }

    /**
     * Remove a gallery image and its file when nothing else uses it
     */
    public function galleryRemove(): void {
        $productId = $this->galleryGuard();
        $imageId = (int)($this->request->getBody()['image_id'] ?? 0);

        $stmt = $this->db->prepare('SELECT image_path FROM product_gallery WHERE id = :id AND product_id = :product_id');
        $stmt->execute(['id' => $imageId, 'product_id' => $productId]);
        $path = $stmt->fetchColumn();
        if ($path === false) {
            $this->backToEdit($productId, 'flash_error', 'Gallery image not found.');
            return;
        }

        $this->db->prepare('DELETE FROM product_gallery WHERE id = :id')->execute(['id' => $imageId]);
        $this->normalizeGallery($productId);

        $stillUsed = $this->db->prepare('SELECT COUNT(*) FROM product_gallery WHERE image_path = :path');
        $stillUsed->execute(['path' => $path]);
        $file = ROOT_PATH . '/public/img/' . basename((string)$path);
        if ((int)$stillUsed->fetchColumn() === 0 && preg_match('/^[a-f0-9]{32}\.(jpg|png|webp)$/', basename((string)$path)) && is_file($file)) {
            unlink($file);
        }

        $this->backToEdit($productId, 'flash_success', 'Gallery image removed.');

        return;
    }

    /**
     * @return array{0: array<string, mixed>, 1: array<int, string>}
     */
    private function validateProduct(array $input, ?int $productId): array {
        $errors = [];
        $text = static fn(string $key): string => trim((string)($input[$key] ?? ''));

        $name = $text('name');
        if ($name === '') {
            $errors[] = 'Product name is required.';
        } elseif (mb_strlen($name) > 255) {
            $errors[] = 'Product name must be 255 characters or fewer.';
        }

        $slug = strtolower($text('slug'));
        if ($slug === '') {
            $slug = strtolower(trim((string)preg_replace('/[^A-Za-z0-9]+/', '-', $name), '-'));
        }
        if ($slug === '' || !preg_match('/^[a-z0-9]+(?:-[a-z0-9]+)*$/', $slug) || strlen($slug) > 255) {
            $errors[] = 'URL slug may contain only lowercase letters, numbers and single hyphens.';
        } elseif ($this->taken('slug', $slug, $productId)) {
            $errors[] = 'Another product already uses this URL slug.';
        }

        $sku = $text('sku');
        if ($sku !== '' && (strlen($sku) > 100 || !preg_match('/^[A-Za-z0-9._-]+$/', $sku))) {
            $errors[] = 'SKU may contain only letters, numbers, dots, hyphens and underscores (100 max).';
        } elseif ($sku !== '' && $this->taken('sku', $sku, $productId)) {
            $errors[] = 'Another product already uses this SKU.';
        }

        $categoryId = filter_var($input['category_id'] ?? null, FILTER_VALIDATE_INT);
        $category = $this->db->prepare('SELECT COUNT(*) FROM categories WHERE id = :id');
        $category->execute(['id' => $categoryId === false ? 0 : $categoryId]);
        if ($categoryId === false || (int)$category->fetchColumn() === 0) {
            $errors[] = 'Choose an existing collection.';
        }

        $price = filter_var($text('price'), FILTER_VALIDATE_FLOAT);
        if ($price === false || $price < 0 || $price > 99999999) {
            $errors[] = 'Price must be a number of 0 or more.';
        }

        $saleRaw = $text('sale_price');
        $salePrice = $saleRaw === '' ? null : filter_var($saleRaw, FILTER_VALIDATE_FLOAT);
        if ($salePrice === false || ($salePrice !== null && ($salePrice < 0 || ($price !== false && $salePrice > $price)))) {
            $errors[] = 'Sale price must be 0 or more and not above the regular price.';
        }

        $stock = filter_var($text('stock_qty'), FILTER_VALIDATE_INT);
        if ($stock === false || $stock < 0 || $stock > 1000000) {
            $errors[] = 'Stock must be a whole number of 0 or more.';
        }

        $status = $text('status');
        if (!in_array($status, ['Active', 'Draft'], true)) {
            $errors[] = 'Status must be Active or Draft.';
        }

        $data = [
            'category_id' => $categoryId === false ? 0 : $categoryId,
            'name' => $name,
            'slug' => $slug,
            'short_description' => $text('short_description') === '' ? null : $text('short_description'),
            'description' => $text('description') === '' ? null : $text('description'),
            'price' => $price === false ? $text('price') : number_format($price, 2, '.', ''),
            'sale_price' => $salePrice === null || $salePrice === false ? ($salePrice === false ? $saleRaw : null) : number_format($salePrice, 2, '.', ''),
            'sku' => $sku === '' ? null : $sku,
            'stock_qty' => $stock === false ? $text('stock_qty') : $stock,
            'status' => in_array($status, ['Active', 'Draft'], true) ? $status : 'Draft',
        ];

        return [$data, $errors];
    }

    private function taken(string $column, string $value, ?int $productId): bool {
        $column = $column === 'sku' ? 'sku' : 'slug';
        $stmt = $this->db->prepare("SELECT COUNT(*) FROM products WHERE {$column} = :value AND id <> :id");
        $stmt->execute(['value' => $value, 'id' => $productId ?? 0]);
        return (int)$stmt->fetchColumn() > 0;
    }

    private function findProduct(int $id): ?array {
        $stmt = $this->db->prepare('SELECT * FROM products WHERE id = :id AND deleted_at IS NULL LIMIT 1');
        $stmt->execute(['id' => $id]);
        $product = $stmt->fetch();
        return $product ?: null;
    }

    private function gallery(int $productId): array {
        $stmt = $this->db->prepare('SELECT id, image_path, display_order FROM product_gallery WHERE product_id = :id ORDER BY display_order, id');
        $stmt->execute(['id' => $productId]);
        return $stmt->fetchAll();
    }

    private function normalizeGallery(int $productId): void {
        $stmt = $this->db->prepare('UPDATE product_gallery SET display_order = :ord WHERE id = :id');
        foreach ($this->gallery($productId) as $index => $image) {
            if ((int)$image['display_order'] !== $index) {
                $stmt->execute(['ord' => $index, 'id' => $image['id']]);
            }
        }
    }

    private function galleryGuard(): int {
        if (!$this->request->validateCsrf()) {
            Session::set('flash_error', 'CSRF verification failed.');
            header('Location: /admin/products');
            exit();
        }
        $product = $this->findProduct((int)($this->request->getBody()['product_id'] ?? 0));
        if (!$product) {
            Session::set('flash_error', 'Product record not found.');
            header('Location: /admin/products');
            exit();
        }
        return (int)$product['id'];
    }

    private function backToEdit(int $productId, string $flashKey, string $message): void {
        Session::set($flashKey, $message);
        header('Location: /admin/products/edit?id=' . $productId);
        exit();
    }

    private function emptyProduct(): array {
        return ['category_id' => 0, 'name' => '', 'slug' => '', 'short_description' => '', 'description' => '',
            'price' => '', 'sale_price' => '', 'sku' => '', 'stock_qty' => '0', 'status' => 'Draft'];
    }

    private function renderForm(?int $productId, array $product, array $gallery, array $errors): void {
        $categories = $this->db->query('SELECT id, name FROM categories ORDER BY name')->fetchAll();
        $this->render('admin/products/form', [
            'productId' => $productId,
            'product' => $product,
            'gallery' => $gallery,
            'categories' => $categories,
            'errors' => $errors,
            'error' => Session::get('flash_error'),
            'success' => Session::get('flash_success'),
        ]);
        Session::remove('flash_error');
        Session::remove('flash_success');
    }

    /**
     * Safe parameterized bulk pricing updates (EGP)
     */
    public function bulkEdit(): void {
        if (!$this->request->validateCsrf()) {
            Session::set('flash_error', 'CSRF verification failed.');
            header('Location: /admin/products');
            exit();
        }

        $input = $this->request->getBody();
        $type = $input['type'] ?? 'flat'; // 'flat' or 'percent'
        $action = $input['action'] ?? 'add'; // 'add' or 'subtract'
        $amount = (float)($input['amount'] ?? 0);

        if ($amount <= 0) {
            Session::set('flash_error', 'Invalid adjustment amount.');
            header('Location: /admin/products');
            exit();
        }

        $operator = ($action === 'add') ? '+' : '-';

        if ($type === 'percent') {
            // Apply percentage calculations safely
            $multiplier = ($action === 'add') ? (1 + ($amount / 100)) : (1 - ($amount / 100));
            $stmt = $this->db->prepare("UPDATE products SET price = GREATEST(0, price * :multiplier) WHERE deleted_at IS NULL");
            $stmt->execute(['multiplier' => $multiplier]);
        } else {
            // Apply flat rate calculations safely
            $stmt = $this->db->prepare("UPDATE products SET price = GREATEST(0, price {$operator} :amount) WHERE deleted_at IS NULL");
            $stmt->execute(['amount' => $amount]);
        }

        Session::set('flash_success', 'Global catalog pricing updated successfully.');
        header('Location: /admin/products');
        exit();
    }

    /**
     * Duplicate existing product record cleanly
     */
    public function duplicate(): void {
        if (!$this->request->validateCsrf()) {
            Session::set('flash_error', 'CSRF verification failed.');
            header('Location: /admin/products');
            exit();
        }

        $input = $this->request->getBody();
        $productId = isset($input['product_id']) ? (int)$input['product_id'] : null;

        if (!$productId) {
            Session::set('flash_error', 'Missing product identifier.');
            header('Location: /admin/products');
            exit();
        }

        $stmt = $this->db->prepare("SELECT * FROM products WHERE id = :id LIMIT 1");
        $stmt->execute(['id' => $productId]);
        $product = $stmt->fetch();

        if (!$product) {
            Session::set('flash_error', 'Product record not found.');
            header('Location: /admin/products');
            exit();
        }

        // Duplicate row variables cleanly
        $newName = $product['name'] . ' (Copy)';
        $newSlug = $product['slug'] . '-' . uniqid();

        $dupStmt = $this->db->prepare("
            INSERT INTO products (category_id, name, slug, short_description, description, price, sale_price, sku, stock_qty, status) 
            VALUES (:category_id, :name, :slug, :short_description, :description, :price, :sale_price, :sku, :stock_qty, 'Draft')
        ");

        $dupStmt->execute([
            'category_id'       => $product['category_id'],
            'name'              => $newName,
            'slug'              => $newSlug,
            'short_description' => $product['short_description'],
            'description'       => $product['description'],
            'price'             => $product['price'],
            'sale_price'        => $product['sale_price'],
            'sku'               => $product['sku'] ? $product['sku'] . '-' . bin2hex(random_bytes(4)) : null,
            'stock_qty'         => $product['stock_qty']
        ]);

        Session::set('flash_success', "Product duplicated successfully as Draft: '{$newName}'.");
        header('Location: /admin/products');
        exit();
    }

    /**
     * Non-destructive soft delete to protect historical order records [1.1.1]
     */
    public function delete(): void {
        if (!$this->request->validateCsrf()) {
            Session::set('flash_error', 'CSRF verification failed.');
            header('Location: /admin/products');
            exit();
        }

        $input = $this->request->getBody();
        $productId = isset($input['product_id']) ? (int)$input['product_id'] : null;

        if ($productId) {
            $stmt = $this->db->prepare("UPDATE products SET deleted_at = NOW() WHERE id = :id");
            $stmt->execute(['id' => $productId]);
            Session::set('flash_success', 'Product record moved to soft deleted trash.');
        }

        header('Location: /admin/products');
        exit();
    }
}

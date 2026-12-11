<?php
declare(strict_types=1);

namespace App\Repositories;

use App\Core\Database;
use PDO;

class ProductRepository {
    private PDO $db;

    public function __construct() {
        $this->db = Database::getConnection();
    }

    /** Allowlisted catalog orderings; the id tiebreaker keeps pages stable. */
    public const SORTS = [
        'newest' => 'p.created_at DESC, p.id DESC',
        'price_asc' => 'p.price ASC, p.id ASC',
        'price_desc' => 'p.price DESC, p.id DESC',
    ];

    /**
     * Retrieve catalog products with filters, an allowlisted sort and an optional page window
     */
    public function all(array $filters = [], ?int $limit = null, int $offset = 0): array {
        [$where, $params] = $this->catalogWhere($filters);
        $sort = self::SORTS[$filters['sort'] ?? 'newest'] ?? self::SORTS['newest'];

        $sql = "SELECT p.*, c.name as category_name,
                (SELECT image_path FROM product_gallery pg WHERE pg.product_id = p.id ORDER BY pg.display_order, pg.id LIMIT 1) as main_image
                FROM products p
                JOIN categories c ON c.id = p.category_id
                WHERE {$where}
                ORDER BY {$sort}";
        if ($limit !== null) {
            $sql .= ' LIMIT :limit OFFSET :offset';
        }

        $stmt = $this->db->prepare($sql);
        foreach ($params as $key => $value) {
            $stmt->bindValue($key, $value);
        }
        if ($limit !== null) {
            $stmt->bindValue('limit', max(1, $limit), PDO::PARAM_INT);
            $stmt->bindValue('offset', max(0, $offset), PDO::PARAM_INT);
        }
        $stmt->execute();
        return $stmt->fetchAll();
    }

    /**
     * Count catalog products matching the same filters as all()
     */
    public function count(array $filters = []): int {
        [$where, $params] = $this->catalogWhere($filters);
        $stmt = $this->db->prepare("SELECT COUNT(*) FROM products p JOIN categories c ON c.id = p.category_id WHERE {$where}");
        $stmt->execute($params);
        return (int)$stmt->fetchColumn();
    }

    /**
     * @return array{0: string, 1: array<string, string>}
     */
    private function catalogWhere(array $filters): array {
        $where = "p.status = 'Active' AND p.deleted_at IS NULL";
        $params = [];

        if (!empty($filters['category'])) {
            $where .= " AND c.slug = :category";
            $params['category'] = (string)$filters['category'];
        }

        if (!empty($filters['search'])) {
            $where .= " AND (p.name LIKE :search_name OR p.description LIKE :search_desc)";
            $params['search_name'] = "%{$filters['search']}%";
            $params['search_desc'] = "%{$filters['search']}%";
        }

        return [$where, $params];
    }

    /**
     * Find product with full variants and gallery details
     */
    public function findBySlug(string $slug): ?array {
        $stmt = $this->db->prepare("SELECT p.*, c.name as category_name FROM products p JOIN categories c ON c.id = p.category_id WHERE p.slug = :slug AND p.status = 'Active' AND p.deleted_at IS NULL LIMIT 1");
        $stmt->execute(['slug' => $slug]);
        $product = $stmt->fetch();

        if (!$product) {
            return null;
        }

        // Fetch gallery images
        $galleryStmt = $this->db->prepare("SELECT image_path FROM product_gallery WHERE product_id = :product_id ORDER BY display_order ASC");
        $galleryStmt->execute(['product_id' => $product['id']]);
        $product['gallery'] = $galleryStmt->fetchAll();
        $product['main_image'] = $product['gallery'][0]['image_path'] ?? null;

        // Fetch variants and their option attributes
        $variantsStmt = $this->db->prepare("
            SELECT pv.id as variant_id, pv.sku, pv.price, pv.stock_qty, 
                   group_concat(pav.value separator ' / ') as attribute_values
            FROM product_variants pv
            LEFT JOIN product_variant_options pvo ON pvo.variant_id = pv.id
            LEFT JOIN product_attribute_values pav ON pav.id = pvo.attribute_value_id
            WHERE pv.product_id = :product_id
            GROUP BY pv.id, pv.sku, pv.price, pv.stock_qty
        ");
        $variantsStmt->execute(['product_id' => $product['id']]);
        $product['variants'] = $variantsStmt->fetchAll();

        return $product;
    }
    // Add these functions inside app/Repositories/ProductRepository.php

/**
 * Retrieve related products in the same category, excluding the active one [1.1.1]
 */
public function getRelatedProducts(int $productId, int $categoryId, int $limit = 4): array {
    $stmt = $this->db->prepare("
        SELECT p.*,
               (SELECT image_path FROM product_gallery pg WHERE pg.product_id = p.id ORDER BY pg.display_order ASC LIMIT 1) as main_image
        FROM products p
        WHERE p.category_id = :category_id 
          AND p.id != :product_id 
          AND p.status = 'Active' 
          AND p.deleted_at IS NULL
        ORDER BY RAND()
        LIMIT :limit
    ");
    
    $stmt->bindValue(':category_id', $categoryId, PDO::PARAM_INT);
    $stmt->bindValue(':product_id', $productId, PDO::PARAM_INT);
    $stmt->bindValue(':limit', $limit, PDO::PARAM_INT);
    
    $stmt->execute();
    return $stmt->fetchAll();
}

/**
 * Query AJAX Search Autocomplete Suggestions
 */
public function searchSuggestions(string $query, int $limit = 5): array {
    $stmt = $this->db->prepare("
        SELECT name, slug, price 
        FROM products 
        WHERE status = 'Active' 
          AND deleted_at IS NULL 
          AND name LIKE :query 
        LIMIT :limit
    ");
    $stmt->bindValue(':query', "%{$query}%", PDO::PARAM_STR);
    $stmt->bindValue(':limit', $limit, PDO::PARAM_INT);
    $stmt->execute();
    return $stmt->fetchAll();
}
}

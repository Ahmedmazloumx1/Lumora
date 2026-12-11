<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title><?php echo $productId ? 'Edit Product' : 'New Product'; ?> | Lumora Admin</title>
    
    <!-- Google Fonts -->
    <link href="https://fonts.googleapis.com/css2?family=Bebas+Neue&family=Inter:wght@300;400;500;600;700&display=swap" rel="stylesheet">
    
    <!-- Bootstrap -->
    <link href="https://cdn.jsdelivr.net/npm/bootstrap@5.3.0/dist/css/bootstrap.min.css" rel="stylesheet">
    <link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.0.0/css/all.min.css">
    
    <style>
        :root {
            --bg-primary: #111111;
            --bg-secondary: #1C1C1F;
            --accent-gold: #D4AF37;
            --accent-gold-hover: #AA820A;
            --text-white: #FFFFFF;
            --text-gray: #8B8B8B;
            --font-headings: 'Bebas Neue', sans-serif;
            --font-body: 'Inter', sans-serif;
        }

        body {
            background-color: var(--bg-primary);
            color: var(--text-white);
            font-family: var(--font-body);
            padding-top: 70px;
        }

        .admin-sidebar {
            height: 100vh;
            position: fixed;
            top: 70px;
            left: 0;
            width: 240px;
            background-color: var(--bg-secondary);
            border-right: 1px solid rgba(255, 255, 255, 0.03);
            padding-top: 2rem;
        }

        .admin-sidebar .nav-link {
            color: var(--text-gray);
            font-family: var(--font-headings);
            font-size: 1.25rem;
            letter-spacing: 0.5px;
            padding: 1rem 1.5rem;
            transition: all 0.3s ease;
        }

        .admin-sidebar .nav-link:hover, .admin-sidebar .nav-link.active {
            color: var(--accent-gold);
            background-color: rgba(212, 175, 55, 0.05);
        }

        .main-content {
            margin-left: 240px;
            padding: 3rem;
        }

        .control-box {
            background-color: var(--bg-secondary);
            border: 1px solid rgba(255, 255, 255, 0.03);
            border-radius: 12px;
            padding: 2rem;
            box-shadow: 0 10px 25px rgba(0,0,0,0.5);
        }

        .table {
            background-color: transparent !important;
            color: var(--text-white) !important;
        }

        .table-dark th {
            font-family: var(--font-headings);
            letter-spacing: 0.5px;
            font-size: 1.1rem;
            color: var(--text-white);
            background-color: #0b0b0c !important;
            padding: 15px 20px;
            border-bottom: 2px solid rgba(212, 175, 55, 0.2) !important;
        }

        .table td {
            background-color: var(--bg-secondary) !important;
            color: var(--text-gray) !important;
            border-bottom: 1px solid rgba(255, 255, 255, 0.03) !important;
            padding: 18px 20px;
        }

        .form-control, .form-select {
            background-color: rgba(255, 255, 255, 0.02) !important;
            border: 1px solid rgba(255, 255, 255, 0.08) !important;
            color: var(--text-white) !important;
            padding: 0.5rem 1rem;
            border-radius: 6px;
        }

        .form-control:focus, .form-select:focus {
            border-color: var(--accent-gold) !important;
            box-shadow: 0 0 0 3px rgba(212, 175, 55, 0.25) !important;
        }

        .btn-gold {
            background-color: var(--accent-gold);
            border-color: var(--accent-gold);
            color: #000000;
            font-family: var(--font-headings);
            font-size: 1.15rem;
            letter-spacing: 0.5px;
            font-weight: bold;
            padding: 0.5rem 1.5rem;
            border-radius: 6px;
            transition: all 0.3s ease;
        }

        .form-label { color: var(--text-gray); font-size: 0.8rem; letter-spacing: 0.5px; }
        .gallery-thumb { width: 96px; height: 96px; object-fit: cover; border-radius: 8px; border: 1px solid rgba(255,255,255,0.08); }

        .btn-gold:hover {
            background-color: var(--accent-gold-hover);
            border-color: var(--accent-gold-hover);
            color: #000000;
        }
    </style>
</head>
<body>

    <!-- Header -->
    <header>
        <nav class="navbar navbar-expand-lg fixed-top shadow" style="background-color: #111111; border-bottom: 1px solid rgba(255, 255, 255, 0.05); height: 70px; z-index: 1030;">
            <div class="container-fluid d-flex justify-content-between">
                <a class="navbar-brand fw-bold text-white ms-3" href="/admin">
                    <i class="fa-solid fa-gem me-2" style="color: var(--accent-gold);"></i>LUMORA <span class="badge bg-warning text-black ms-2" style="font-size: 0.75rem; background-color: var(--accent-gold) !important;">ADMIN</span>
                </a>
                <form action="/logout" method="post" class="d-inline"><input type="hidden" name="csrf_token" value="<?php echo htmlspecialchars(\App\Core\Session::get('csrf_token')); ?>"><button type="submit" class="btn btn-outline-light btn-sm fw-bold me-3">Logout</button></form>
            </div>
        </nav>
    </header>

    <!-- Unified Sidebar Navigation featuring all 7 sections [1.1.1] -->
    <aside class="admin-sidebar d-none d-md-block">
        <ul class="nav flex-column">
            <li><a href="/admin" class="nav-link"><i class="fa-solid fa-chart-line me-2"></i> Dashboard</a></li>
            <li><a href="/admin/products" class="nav-link active"><i class="fa-solid fa-boxes-stacked me-2"></i> Inventory Control</a></li>
            <li><a href="/admin/custom-orders" class="nav-link"><i class="fa-solid fa-wand-magic-sparkles me-2"></i> Bespoke Requests</a></li>
            <li><a href="/admin/categories" class="nav-link"><i class="fa-solid fa-folder-open me-2"></i> Manage Collections</a></li>
            <li><a href="/admin/users" class="nav-link"><i class="fa-solid fa-users me-2"></i> Manage Users</a></li>
            <li><a href="/admin/orders" class="nav-link"><i class="fa-solid fa-receipt me-2"></i> Manage Orders</a></li>
            <li><a href="/admin/content" class="nav-link"><i class="fa-solid fa-folder-open me-2"></i> Web Content CMS</a></li>
        </ul>
    </aside>

    <!-- Main Content -->
    <main class="main-content">
        <div class="container-fluid">
            <?php $csrf = htmlspecialchars((string)\App\Core\Session::get('csrf_token')); $v = static fn(string $k): string => htmlspecialchars((string)($product[$k] ?? '')); ?>
            <div class="d-flex justify-content-between align-items-center mb-4">
                <h2 class="fw-bold mb-0" style="font-family: var(--font-headings); font-size: 2.25rem; letter-spacing: 0.5px;"><?php echo $productId ? 'EDIT PRODUCT #PROD-' . (int)$productId : 'NEW PRODUCT'; ?></h2>
                <a href="/admin/products" class="btn btn-outline-light btn-sm"><i class="fa-solid fa-arrow-left me-1"></i> Back to inventory</a>
            </div>

            <?php if (!empty($success)) { ?>
                <div class="alert alert-success border-0 small text-center mb-4" style="background-color: rgba(16, 185, 129, 0.1); color: #34d399;">
                    <i class="fa-solid fa-circle-check me-2"></i> <?php echo htmlspecialchars($success); ?>
                </div>
            <?php } ?>

            <?php if (!empty($error)) { ?>
                <div class="alert alert-danger border-0 small text-center mb-4" style="background-color: rgba(239, 68, 68, 0.1); color: #f87171;">
                    <i class="fa-solid fa-triangle-exclamation me-2"></i> <?php echo htmlspecialchars($error); ?>
                </div>
            <?php } ?>

            <?php if (!empty($errors)) { ?>
                <div class="alert alert-danger border-0 small mb-4" role="alert" style="background-color: rgba(239, 68, 68, 0.1); color: #f87171;">
                    <strong>The product was not saved:</strong>
                    <ul class="mb-0 mt-2"><?php foreach ($errors as $message) { ?><li><?php echo htmlspecialchars($message); ?></li><?php } ?></ul>
                </div>
            <?php } ?>

            <div class="control-box mb-5">
                <form method="POST" action="<?php echo $productId ? '/admin/products/update' : '/admin/products/store'; ?>">
                    <input type="hidden" name="csrf_token" value="<?php echo $csrf; ?>">
                    <?php if ($productId) { ?><input type="hidden" name="product_id" value="<?php echo (int)$productId; ?>"><?php } ?>
                    <div class="row g-3">
                        <div class="col-md-8">
                            <label class="form-label" for="name">PRODUCT NAME</label>
                            <input class="form-control" id="name" name="name" required maxlength="255" value="<?php echo $v('name'); ?>">
                        </div>
                        <div class="col-md-4">
                            <label class="form-label" for="status">STATUS</label>
                            <select class="form-select" id="status" name="status">
                                <?php foreach (['Draft' => 'Draft (hidden from the store)', 'Active' => 'Active (visible in the store)'] as $value => $label) { ?>
                                    <option value="<?php echo $value; ?>" <?php echo ($product['status'] ?? 'Draft') === $value ? 'selected' : ''; ?>><?php echo $label; ?></option>
                                <?php } ?>
                            </select>
                        </div>
                        <div class="col-md-6">
                            <label class="form-label" for="slug">URL SLUG (blank = from name)</label>
                            <input class="form-control" id="slug" name="slug" maxlength="255" pattern="[a-z0-9]+(-[a-z0-9]+)*" value="<?php echo $v('slug'); ?>">
                        </div>
                        <div class="col-md-6">
                            <label class="form-label" for="sku">SKU (optional, unique)</label>
                            <input class="form-control" id="sku" name="sku" maxlength="100" value="<?php echo $v('sku'); ?>">
                        </div>
                        <div class="col-md-3">
                            <label class="form-label" for="category_id">COLLECTION</label>
                            <select class="form-select" id="category_id" name="category_id" required>
                                <option value="">Choose…</option>
                                <?php foreach ($categories as $cat) { ?>
                                    <option value="<?php echo (int)$cat['id']; ?>" <?php echo (int)($product['category_id'] ?? 0) === (int)$cat['id'] ? 'selected' : ''; ?>><?php echo htmlspecialchars($cat['name']); ?></option>
                                <?php } ?>
                            </select>
                        </div>
                        <div class="col-md-3">
                            <label class="form-label" for="price">PRICE (EGP)</label>
                            <input class="form-control" id="price" name="price" type="number" min="0" step="0.01" required value="<?php echo $v('price'); ?>">
                        </div>
                        <div class="col-md-3">
                            <label class="form-label" for="sale_price">SALE PRICE (optional)</label>
                            <input class="form-control" id="sale_price" name="sale_price" type="number" min="0" step="0.01" value="<?php echo $v('sale_price'); ?>">
                        </div>
                        <div class="col-md-3">
                            <label class="form-label" for="stock_qty">STOCK</label>
                            <input class="form-control" id="stock_qty" name="stock_qty" type="number" min="0" step="1" required value="<?php echo $v('stock_qty'); ?>">
                        </div>
                        <div class="col-12">
                            <label class="form-label" for="short_description">SHORT DESCRIPTION</label>
                            <input class="form-control" id="short_description" name="short_description" value="<?php echo $v('short_description'); ?>">
                        </div>
                        <div class="col-12">
                            <label class="form-label" for="description">DESCRIPTION</label>
                            <textarea class="form-control" id="description" name="description" rows="5"><?php echo $v('description'); ?></textarea>
                        </div>
                        <div class="col-12 text-end">
                            <button type="submit" class="btn btn-gold"><?php echo $productId ? 'SAVE CHANGES' : 'CREATE PRODUCT'; ?></button>
                        </div>
                    </div>
                </form>
            </div>

            <?php if ($productId) { ?>
            <div class="control-box">
                <h4 class="text-white fw-bold mb-3" style="font-family: var(--font-headings); letter-spacing: 0.5px;"><i class="fa-solid fa-images me-2" style="color: var(--accent-gold);"></i> GALLERY</h4>
                <p class="small" style="color: var(--text-gray);">The first image is the product's main image in the store. JPG, PNG or WebP, up to 5 MB.</p>

                <form method="POST" action="/admin/products/gallery/upload" enctype="multipart/form-data" class="d-flex gap-2 align-items-center mb-4">
                    <input type="hidden" name="csrf_token" value="<?php echo $csrf; ?>">
                    <input type="hidden" name="product_id" value="<?php echo (int)$productId; ?>">
                    <input class="form-control" type="file" name="gallery_image" accept="image/jpeg,image/png,image/webp" required style="max-width: 420px;">
                    <button type="submit" class="btn btn-gold">UPLOAD IMAGE</button>
                </form>

                <?php if (empty($gallery)) { ?>
                    <p class="mb-0" style="color: var(--text-gray);">No images yet. The store shows a placeholder.</p>
                <?php } else { ?>
                    <ol class="list-unstyled mb-0" id="gallery-list">
                        <?php $last = count($gallery) - 1; foreach ($gallery as $i => $image) { ?>
                        <li class="d-flex align-items-center gap-3 py-2 border-bottom" style="border-color: rgba(255,255,255,0.05) !important;" data-image-id="<?php echo (int)$image['id']; ?>">
                            <span class="text-white fw-bold" style="width: 2rem;"><?php echo $i + 1; ?></span>
                            <img class="gallery-thumb" src="/public/img/<?php echo htmlspecialchars(rawurlencode(basename((string)$image['image_path']))); ?>" alt="Gallery image <?php echo $i + 1; ?>">
                            <span class="small flex-grow-1" style="color: var(--text-gray);"><?php echo $i === 0 ? 'Main image' : ''; ?></span>
                            <?php foreach (['up' => ['fa-arrow-up', 'Move up', $i === 0], 'down' => ['fa-arrow-down', 'Move down', $i === $last]] as $dir => [$icon, $label, $disabled]) { ?>
                            <form method="POST" action="/admin/products/gallery/move" class="d-inline">
                                <input type="hidden" name="csrf_token" value="<?php echo $csrf; ?>">
                                <input type="hidden" name="product_id" value="<?php echo (int)$productId; ?>">
                                <input type="hidden" name="image_id" value="<?php echo (int)$image['id']; ?>">
                                <input type="hidden" name="direction" value="<?php echo $dir; ?>">
                                <button type="submit" class="btn btn-sm btn-outline-light" title="<?php echo $label; ?>" aria-label="<?php echo $label; ?>" <?php echo $disabled ? 'disabled' : ''; ?>><i class="fa-solid <?php echo $icon; ?>"></i></button>
                            </form>
                            <?php } ?>
                            <form method="POST" action="/admin/products/gallery/remove" class="d-inline">
                                <input type="hidden" name="csrf_token" value="<?php echo $csrf; ?>">
                                <input type="hidden" name="product_id" value="<?php echo (int)$productId; ?>">
                                <input type="hidden" name="image_id" value="<?php echo (int)$image['id']; ?>">
                                <button type="submit" class="btn btn-sm btn-outline-danger" title="Remove image" aria-label="Remove image" onclick="return confirm('Remove this image from the gallery?')"><i class="fa-solid fa-trash-can"></i></button>
                            </form>
                        </li>
                        <?php } ?>
                    </ol>
                <?php } ?>
            </div>
            <?php } ?>
        </div>
    </main>

</body>
</html>

import * as inventoryService from "../services/inventoryService.js";
import * as inventoryExcelService from "../services/inventoryExcelService.js";

/**
 * Controller untuk modul Inventaris Barang dan Kategori Barang.
 * Berperan menghubungkan route HTTP dengan inventoryService.
 */

// ==========================================
// KONTROLLER KATEGORI BARANG
// ==========================================

export async function getCategories(req, res, next) {
  try {
    const search = String(req.query.search || "");
    const categories = await inventoryService.getAllCategories({ search });
    res.json({
      success: true,
      data: categories,
    });
  } catch (err) {
    next(err);
  }
}

export async function getCategoryById(req, res, next) {
  try {
    const id = Number(req.params.id);
    const category = await inventoryService.getCategoryById(id);
    if (!category) {
      return res.status(404).json({
        success: false,
        message: "Kategori tidak ditemukan",
      });
    }
    res.json({
      success: true,
      data: category,
    });
  } catch (err) {
    next(err);
  }
}

export async function createCategory(req, res, next) {
  try {
    const { category_name } = req.body;
    const newCategory = await inventoryService.createCategory({
      category_name,
      actorUserId: req.user?.user_id,
      actorName: req.user?.full_name,
    });

    res.status(201).json({
      success: true,
      message: `Kategori "${newCategory.category_name}" berhasil ditambahkan`,
      data: newCategory,
    });
  } catch (err) {
    next(err);
  }
}

export async function updateCategory(req, res, next) {
  try {
    const id = Number(req.params.id);
    const { category_name } = req.body;

    const updatedCategory = await inventoryService.updateCategory({
      category_id: id,
      category_name,
      actorUserId: req.user?.user_id,
      actorName: req.user?.full_name,
    });

    res.json({
      success: true,
      message: `Kategori "${updatedCategory.category_name}" berhasil diperbarui`,
      data: updatedCategory,
    });
  } catch (err) {
    next(err);
  }
}

export async function deleteCategory(req, res, next) {
  try {
    const id = Number(req.params.id);
    const result = await inventoryService.deleteCategory({
      category_id: id,
      actorUserId: req.user?.user_id,
      actorName: req.user?.full_name,
    });

    res.json({
      success: true,
      message: result.message,
    });
  } catch (err) {
    next(err);
  }
}

// ==========================================
// KONTROLLER INVENTARIS BARANG
// ==========================================

export async function getItems(req, res, next) {
  try {
    const { search, category_id, condition, availability_status, is_active } = req.query;

    const result = await inventoryService.getItems({
      search,
      category_id,
      condition,
      availability_status,
      is_active,
    });

    res.json({
      success: true,
      data: result.items,
      stats: result.stats,
    });
  } catch (err) {
    next(err);
  }
}

export async function getItemById(req, res, next) {
  try {
    const id = Number(req.params.id);
    const item = await inventoryService.getItemById(id);
    if (!item) {
      return res.status(404).json({
        success: false,
        message: "Barang tidak ditemukan",
      });
    }

    res.json({
      success: true,
      data: item,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Mengunggah file foto barang inventaris (hanya Tendik).
 * Mengembalikan static URL yang dapat diakses oleh frontend.
 */
export async function uploadItemPhoto(req, res, next) {
  try {
    if (!req.file) {
      return res.status(400).json({
        success: false,
        message: "File foto barang tidak ditemukan. Harap sertakan file gambar.",
      });
    }

    const imageUrl = `/api/uploads/items/${req.file.filename}`;

    res.status(200).json({
      success: true,
      message: "Foto barang berhasil diunggah",
      data: {
        filename: req.file.filename,
        image_url: imageUrl,
        size: req.file.size,
        mimetype: req.file.mimetype,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function createItem(req, res, next) {
  try {
    const { item_name, category_id, item_condition, availability_status } = req.body;
    let imageUrl = req.body?.image_url;
    if (req.file) {
      imageUrl = `/api/uploads/items/${req.file.filename}`;
    }

    const newItem = await inventoryService.createItem({
      item_name,
      category_id,
      item_condition,
      availability_status,
      image_url: imageUrl,
      actorUserId: req.user?.user_id,
      actorName: req.user?.full_name,
    });

    res.status(201).json({
      success: true,
      message: `Barang "${newItem.item_name}" berhasil ditambahkan ke inventaris`,
      data: newItem,
    });
  } catch (err) {
    next(err);
  }
}

export async function updateItem(req, res, next) {
  try {
    const id = Number(req.params.id);
    const { item_name, category_id, item_condition, availability_status } = req.body;
    let imageUrl = req.body?.image_url;
    if (req.file) {
      imageUrl = `/api/uploads/items/${req.file.filename}`;
    }

    const updatedItem = await inventoryService.updateItem({
      item_id: id,
      item_name,
      category_id,
      item_condition,
      availability_status,
      image_url: imageUrl,
      actorUserId: req.user?.user_id,
      actorName: req.user?.full_name,
    });

    res.json({
      success: true,
      message: `Data barang "${updatedItem.item_name}" berhasil diperbarui`,
      data: updatedItem,
    });
  } catch (err) {
    next(err);
  }
}

export async function toggleItemActive(req, res, next) {
  try {
    const id = Number(req.params.id);
    const { is_active } = req.body;

    const updatedItem = await inventoryService.toggleItemActive({
      item_id: id,
      is_active,
      actorUserId: req.user?.user_id,
      actorName: req.user?.full_name,
    });

    const statusText = updatedItem.is_active ? "diaktifkan kembali" : "dinonaktifkan";

    res.json({
      success: true,
      message: `Barang "${updatedItem.item_name}" berhasil ${statusText}`,
      data: updatedItem,
    });
  } catch (err) {
    next(err);
  }
}


// ==========================================
// KONTROLLER EKSPOR / IMPOR EXCEL
// ==========================================

function sendXlsx(res, { buffer, filename }) {
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.setHeader("Access-Control-Expose-Headers", "Content-Disposition");
  res.send(buffer);
}

function parseBool(value, fallback) {
  if (value === undefined || value === null || value === "") return fallback;
  return ["true", "1", "ya", "yes", "on"].includes(String(value).toLowerCase());
}

// GET /api/inventory/items/export -> unduh data inventaris (.xlsx) sesuai filter daftar barang
export async function exportItems(req, res, next) {
  try {
    const { search, category_id, condition, availability_status, is_active } = req.query;
    const file = await inventoryExcelService.exportInventoryToExcel({
      search,
      category_id,
      condition,
      availability_status,
      is_active,
    });
    sendXlsx(res, file);
  } catch (err) {
    next(err);
  }
}

// GET /api/inventory/import/template -> unduh template impor (.xlsx)
export async function downloadImportTemplate(req, res, next) {
  try {
    sendXlsx(res, await inventoryExcelService.buildImportTemplate());
  } catch (err) {
    next(err);
  }
}

// POST /api/inventory/import (multipart: file, default_category_id, skip_existing, dry_run)
export async function importItems(req, res, next) {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, message: "File Excel (.xlsx) wajib diunggah" });
    }

    const dryRun = parseBool(req.body?.dry_run, true);
    const result = await inventoryExcelService.importInventoryFromExcel({
      buffer: req.file.buffer,
      defaultCategoryId: req.body?.default_category_id || null,
      skipExisting: parseBool(req.body?.skip_existing, true),
      dryRun,
      actorUserId: req.user?.user_id,
      actorName: req.user?.full_name,
    });

    res.status(dryRun ? 200 : 201).json({
      success: true,
      message: dryRun
        ? `File berhasil diperiksa: ${result.summary.ready} barang siap diimpor`
        : `${result.imported} barang berhasil diimpor ke inventaris`,
      data: result,
    });
  } catch (err) {
    next(err);
  }
}

// GET /api/inventory/report/export -> unduh laporan inventaris (.xlsx) untuk Tendik & Kadep
export async function exportInventoryReport(req, res, next) {
  try {
    const { search, availability_status } = req.query;
    const exportedBy = `${req.user?.full_name || "-"} (${req.user?.role || "-"})`;
    const file = await inventoryExcelService.exportInventoryReportToExcel(
      { search, availability_status },
      { exportedBy }
    );
    sendXlsx(res, file);
  } catch (err) {
    next(err);
  }
}

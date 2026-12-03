/**
 * inventoryExcelService.js — Ekspor & Impor data inventaris barang dalam format Excel (.xlsx).
 *
 * Kolom Excel mengikuti kolom tabel `items` di database:
 *   Nama Barang        -> items.item_name            (wajib, 2–150 karakter)
 *   Kategori           -> item_categories.category_name (dibuat otomatis jika belum ada)
 *   Kondisi Fisik      -> items.item_condition       (Baik / Rusak Ringan / Rusak Berat)
 *   Status Operasional -> items.availability_status  (Tersedia / Perbaikan / Tidak Tersedia)
 *   Aktif di Katalog   -> items.is_active            (Ya / Tidak)
 *
 * Impor juga dapat membaca file pengadaan (mis. "Data Inventaris FBS.xlsx") karena
 * baris header dicari otomatis dan kolom "Uraian Barang" dikenali sebagai Nama Barang.
 * Kolom lain yang tidak ada di database (No, Deskripsi, Vol, Satuan, Kode Barang, ID) diabaikan.
 */

import ExcelJS from "exceljs";
import db from "../config/db.js";
import * as inventoryService from "./inventoryService.js";

/**
 * ExcelJS menyimpan tanggal sebagai UTC; geser +7 jam agar jam yang tampil di Excel = WIB.
 */
export function toWibExcelDate(value) {
  if (!value) return null;
  return new Date(new Date(value).getTime() + 7 * 60 * 60 * 1000);
}

export const MAX_IMPORT_ROWS = 1000;
const HEADER_SCAN_ROWS = 30;

export const CONDITION_LABELS = {
  good: "Baik",
  minor_damage: "Rusak Ringan",
  major_damage: "Rusak Berat",
};

export const STATUS_LABELS = {
  available: "Tersedia",
  borrowed: "Sedang Dipinjam",
  maintenance: "Perbaikan",
  unavailable: "Tidak Tersedia",
};

// Status yang boleh diisi lewat impor ('borrowed' hanya boleh lewat proses serah terima)
const IMPORTABLE_STATUS_LABELS = ["Tersedia", "Perbaikan", "Tidak Tersedia"];

function normalizeKey(value) {
  return String(value ?? "")
    .toLowerCase()
    .replace(/[*_]/g, " ")
    .replace(/[^a-z0-9/ ]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

// Alias header -> field database
const HEADER_ALIASES = {
  item_name: ["nama barang", "uraian barang", "nama", "item name", "barang"],
  category_name: ["kategori", "kategori barang", "category", "category name"],
  item_condition: ["kondisi fisik", "kondisi", "item condition", "condition"],
  availability_status: ["status operasional", "status", "availability status", "status ketersediaan"],
  is_active: ["aktif di katalog", "keaktifan katalog", "aktif", "is active", "status aktif"],
};

const CONDITION_INPUT = {
  baik: "good",
  good: "good",
  "rusak ringan": "minor_damage",
  "minor damage": "minor_damage",
  "rusak berat": "major_damage",
  "major damage": "major_damage",
};

const STATUS_INPUT = {
  tersedia: "available",
  available: "available",
  perbaikan: "maintenance",
  "dalam perbaikan": "maintenance",
  maintenance: "maintenance",
  "tidak tersedia": "unavailable",
  unavailable: "unavailable",
  dipinjam: "borrowed",
  "sedang dipinjam": "borrowed",
  borrowed: "borrowed",
};

const ACTIVE_INPUT = {
  ya: true,
  aktif: true,
  "aktif di katalog": true,
  true: true,
  1: true,
  tidak: false,
  nonaktif: false,
  dinonaktifkan: false,
  false: false,
  0: false,
};

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

/** Mengubah nilai sel ExcelJS (rich text, formula, hyperlink, dll.) menjadi string polos. */
function cellText(value) {
  if (value === null || value === undefined) return "";
  if (typeof value === "object") {
    if (Array.isArray(value.richText)) return value.richText.map((r) => r.text).join("");
    if ("result" in value) return cellText(value.result);
    if ("text" in value) return cellText(value.text);
    if (value instanceof Date) return value.toISOString();
    return "";
  }
  return String(value);
}

function cleanText(value) {
  return cellText(value).replace(/\s+/g, " ").trim();
}

export function styleHeaderRow(row) {
  row.font = { bold: true, color: { argb: "FFFFFFFF" } };
  row.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
  row.height = 22;
  row.eachCell((cell) => {
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1E3F70" } };
    cell.border = {
      top: { style: "thin", color: { argb: "FF94A3B8" } },
      bottom: { style: "thin", color: { argb: "FF94A3B8" } },
      left: { style: "thin", color: { argb: "FF94A3B8" } },
      right: { style: "thin", color: { argb: "FF94A3B8" } },
    };
  });
}

function addListValidation(sheet, column, values, fromRow, toRow) {
  for (let r = fromRow; r <= toRow; r++) {
    sheet.getCell(`${column}${r}`).dataValidation = {
      type: "list",
      allowBlank: true,
      formulae: [`"${values.join(",")}"`],
      showErrorMessage: true,
      errorTitle: "Nilai tidak valid",
      error: `Pilih salah satu: ${values.join(", ")}`,
    };
  }
}

// ==========================================
// EKSPOR
// ==========================================

/**
 * Membuat file Excel berisi data inventaris (mengikuti filter yang sama dengan daftar barang).
 * @returns {Promise<{buffer: Buffer, filename: string, count: number}>}
 */
export async function exportInventoryToExcel(filters = {}, now = new Date()) {
  const { items, stats } = await inventoryService.getItems(filters);

  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Enventory UNP";
  workbook.created = now;

  const sheet = workbook.addWorksheet("Data Inventaris", {
    views: [{ state: "frozen", ySplit: 4 }],
  });

  sheet.columns = [
    { key: "no", width: 6 },
    { key: "item_id", width: 11 },
    { key: "item_name", width: 48 },
    { key: "category_name", width: 24 },
    { key: "item_condition", width: 16 },
    { key: "availability_status", width: 20 },
    { key: "is_active", width: 17 },
    { key: "updated_at", width: 20 },
  ];

  const stamp = new Intl.DateTimeFormat("id-ID", {
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Asia/Jakarta",
  }).format(now);

  sheet.mergeCells("A1:H1");
  sheet.getCell("A1").value = "DATA INVENTARIS BARANG — DEPARTEMEN BAHASA INGGRIS UNP";
  sheet.getCell("A1").font = { bold: true, size: 14, color: { argb: "FF1E3F70" } };
  sheet.mergeCells("A2:H2");
  sheet.getCell("A2").value =
    `Diekspor ${stamp} WIB • ${items.length} barang • ` +
    `Tersedia ${stats.available_items} • Dipinjam ${stats.borrowed_items} • Perbaikan ${stats.maintenance_items} • Nonaktif ${stats.inactive_items}`;
  sheet.getCell("A2").font = { size: 10, color: { argb: "FF64748B" } };

  const header = sheet.getRow(4);
  header.values = [
    "No",
    "ID Barang",
    "Nama Barang",
    "Kategori",
    "Kondisi Fisik",
    "Status Operasional",
    "Aktif di Katalog",
    "Terakhir Diperbarui",
  ];
  styleHeaderRow(header);

  items.forEach((item, index) => {
    const row = sheet.addRow({
      no: index + 1,
      item_id: item.item_id,
      item_name: item.item_name,
      category_name: item.category_name,
      item_condition: CONDITION_LABELS[item.item_condition] || item.item_condition,
      availability_status: STATUS_LABELS[item.availability_status] || item.availability_status,
      is_active: item.is_active ? "Ya" : "Tidak",
      updated_at: toWibExcelDate(item.updated_at),
    });
    row.getCell("updated_at").numFmt = "dd/mm/yyyy hh:mm";
    row.alignment = { vertical: "top", wrapText: true };
  });

  if (items.length > 0) {
    sheet.autoFilter = { from: "A4", to: `H${4 + items.length}` };
  }

  const datePart = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta" }).format(now);
  const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
  return { buffer, filename: `data-inventaris-${datePart}.xlsx`, count: items.length };
}

// ==========================================
// EKSPOR LAPORAN INVENTARIS (Tendik & Kadep)
// ==========================================

function filterDescription(filters) {
  const parts = [];
  if (filters.availability_status && filters.availability_status !== "all") {
    parts.push(`Status: ${STATUS_LABELS[filters.availability_status] || filters.availability_status}`);
  }
  if (filters.search && String(filters.search).trim()) parts.push(`Pencarian: "${String(filters.search).trim()}"`);
  return parts.length ? parts.join(" • ") : "Semua barang";
}

/**
 * Laporan inventaris dalam Excel: sheet "Ringkasan" (rekap per status, kondisi, kategori)
 * dan sheet "Daftar Barang". Filter sama dengan tab Laporan Inventaris (status & pencarian).
 */
export async function exportInventoryReportToExcel(filters = {}, { exportedBy = "-", now = new Date() } = {}) {
  const { items } = await inventoryService.getItems(filters);

  const stamp = new Intl.DateTimeFormat("id-ID", {
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Asia/Jakarta",
  }).format(now);

  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Enventory UNP";
  workbook.created = now;

  // ---------- Sheet 1: Ringkasan ----------
  const summary = workbook.addWorksheet("Ringkasan");
  summary.columns = [{ width: 34 }, { width: 14 }, { width: 14 }, { width: 14 }, { width: 14 }, { width: 14 }];

  const title = (text, row) => {
    summary.mergeCells(`A${row}:F${row}`);
    summary.getCell(`A${row}`).value = text;
    summary.getCell(`A${row}`).font = { bold: true, size: 14, color: { argb: "FF1E3F70" } };
  };
  title("LAPORAN INVENTARIS BARANG — DEPARTEMEN BAHASA INGGRIS UNP", 1);
  const meta = [
    ["Tanggal laporan", `${stamp} WIB`],
    ["Diekspor oleh", exportedBy],
    ["Filter", filterDescription(filters)],
    ["Jumlah barang", items.length],
  ];
  meta.forEach(([k, v], i) => {
    const row = summary.getRow(3 + i);
    row.values = [k, v];
    row.getCell(1).font = { bold: true, color: { argb: "FF64748B" } };
    summary.mergeCells(`B${3 + i}:F${3 + i}`);
    row.getCell(2).alignment = { horizontal: "left" };
  });

  const countBy = (fn) => items.reduce((acc, it) => acc.set(fn(it), (acc.get(fn(it)) || 0) + 1), new Map());

  // Rekap status & kondisi
  let r = 9;
  const section = (label) => {
    summary.getCell(`A${r}`).value = label;
    summary.getCell(`A${r}`).font = { bold: true, size: 12, color: { argb: "FF1E3F70" } };
    r += 1;
  };
  const table = (headers, rows) => {
    const header = summary.getRow(r);
    header.values = headers;
    styleHeaderRow(header);
    r += 1;
    rows.forEach((vals) => {
      summary.getRow(r).values = vals;
      r += 1;
    });
    r += 1;
  };

  const byStatus = countBy((it) => (it.is_active ? it.availability_status : "inactive"));
  section("Rekap Status Operasional");
  table(
    ["Status", "Jumlah"],
    [
      ...Object.entries(STATUS_LABELS).map(([key, label]) => [label, byStatus.get(key) || 0]),
      ["Dinonaktifkan", byStatus.get("inactive") || 0],
    ]
  );

  const byCondition = countBy((it) => it.item_condition);
  section("Rekap Kondisi Fisik");
  table(
    ["Kondisi", "Jumlah"],
    Object.entries(CONDITION_LABELS).map(([key, label]) => [label, byCondition.get(key) || 0])
  );

  // Rekap per kategori
  const categories = new Map();
  for (const it of items) {
    const c = categories.get(it.category_name) || { total: 0, available: 0, borrowed: 0, maintenance: 0, damaged: 0 };
    c.total += 1;
    if (it.is_active && it.availability_status === "available") c.available += 1;
    if (it.availability_status === "borrowed") c.borrowed += 1;
    if (it.availability_status === "maintenance") c.maintenance += 1;
    if (it.item_condition !== "good") c.damaged += 1;
    categories.set(it.category_name, c);
  }
  section("Rekap per Kategori");
  table(
    ["Kategori", "Total", "Tersedia", "Dipinjam", "Perbaikan", "Rusak"],
    [...categories.entries()]
      .sort((a, b) => a[0].localeCompare(b[0], "id"))
      .map(([name, c]) => [name, c.total, c.available, c.borrowed, c.maintenance, c.damaged])
  );

  // ---------- Sheet 2: Daftar Barang ----------
  const list = workbook.addWorksheet("Daftar Barang", { views: [{ state: "frozen", ySplit: 1 }] });
  list.columns = [
    { header: "No", key: "no", width: 6 },
    { header: "ID Barang", key: "item_id", width: 11 },
    { header: "Nama Barang", key: "item_name", width: 48 },
    { header: "Kategori", key: "category_name", width: 24 },
    { header: "Kondisi Fisik", key: "item_condition", width: 16 },
    { header: "Status Operasional", key: "availability_status", width: 20 },
    { header: "Aktif di Katalog", key: "is_active", width: 17 },
    { header: "Terakhir Diperbarui", key: "updated_at", width: 20 },
  ];
  styleHeaderRow(list.getRow(1));
  items.forEach((item, index) => {
    const row = list.addRow({
      no: index + 1,
      item_id: item.item_id,
      item_name: item.item_name,
      category_name: item.category_name,
      item_condition: CONDITION_LABELS[item.item_condition] || item.item_condition,
      availability_status: STATUS_LABELS[item.availability_status] || item.availability_status,
      is_active: item.is_active ? "Ya" : "Tidak",
      updated_at: toWibExcelDate(item.updated_at),
    });
    row.getCell("updated_at").numFmt = "dd/mm/yyyy hh:mm";
  });
  if (items.length > 0) list.autoFilter = { from: "A1", to: `H${1 + items.length}` };

  const datePart = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta" }).format(now);
  const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
  return { buffer, filename: `laporan-inventaris-${datePart}.xlsx`, count: items.length };
}

// ==========================================
// TEMPLATE IMPOR
// ==========================================

export async function buildImportTemplate() {
  const categories = await inventoryService.getAllCategories();

  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Enventory UNP";

  const sheet = workbook.addWorksheet("Data Barang", { views: [{ state: "frozen", ySplit: 1 }] });
  sheet.columns = [
    { header: "Nama Barang *", key: "item_name", width: 48 },
    { header: "Kategori", key: "category_name", width: 24 },
    { header: "Kondisi Fisik", key: "item_condition", width: 16 },
    { header: "Status Operasional", key: "availability_status", width: 20 },
    { header: "Aktif di Katalog", key: "is_active", width: 17 },
  ];
  styleHeaderRow(sheet.getRow(1));

  sheet.addRow({
    item_name: "Proyektor Epson EB-X400",
    category_name: categories[0]?.category_name || "Elektronik",
    item_condition: "Baik",
    availability_status: "Tersedia",
    is_active: "Ya",
  });

  addListValidation(sheet, "C", Object.values(CONDITION_LABELS), 2, MAX_IMPORT_ROWS + 1);
  addListValidation(sheet, "D", IMPORTABLE_STATUS_LABELS, 2, MAX_IMPORT_ROWS + 1);
  addListValidation(sheet, "E", ["Ya", "Tidak"], 2, MAX_IMPORT_ROWS + 1);

  const guide = workbook.addWorksheet("Petunjuk");
  guide.columns = [{ width: 24 }, { width: 80 }];
  const lines = [
    ["PETUNJUK PENGISIAN", ""],
    ["", ""],
    ["Nama Barang *", "Wajib diisi, 2–150 karakter. (Kolom \"Uraian Barang\" juga dikenali.)"],
    ["Kategori", "Nama kategori. Jika belum ada akan dibuat otomatis. Jika kosong, dipakai kategori default yang dipilih saat impor."],
    ["Kondisi Fisik", "Baik / Rusak Ringan / Rusak Berat. Kosong = Baik."],
    ["Status Operasional", "Tersedia / Perbaikan / Tidak Tersedia. Kosong = Tersedia. (Status \"Dipinjam\" hanya lewat serah terima.)"],
    ["Aktif di Katalog", "Ya / Tidak. Kosong = Ya."],
    ["Kolom lain", "Kolom seperti No, Deskripsi, Vol, Satuan, Kode Barang akan diabaikan."],
    ["Batas", `Maksimal ${MAX_IMPORT_ROWS} baris per file, ukuran file maks 5 MB.`],
    ["", ""],
    ["KATEGORI YANG SUDAH ADA", ""],
    ...categories.map((c) => ["", c.category_name]),
  ];
  lines.forEach((l) => guide.addRow(l));
  guide.getCell("A1").font = { bold: true, size: 13, color: { argb: "FF1E3F70" } };
  guide.getCell("A11").font = { bold: true, color: { argb: "FF1E3F70" } };
  for (let r = 3; r <= 9; r++) guide.getCell(`A${r}`).font = { bold: true };

  const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
  return { buffer, filename: "template-impor-inventaris.xlsx" };
}

// ==========================================
// IMPOR
// ==========================================

function detectHeader(sheet) {
  const maxRow = Math.min(sheet.rowCount, HEADER_SCAN_ROWS);
  for (let r = 1; r <= maxRow; r++) {
    const row = sheet.getRow(r);
    const map = {};
    row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
      const key = normalizeKey(cellText(cell.value));
      if (!key) return;
      for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
        if (map[field] === undefined && aliases.includes(key)) {
          map[field] = colNumber;
          break;
        }
      }
    });
    if (map.item_name !== undefined) return { headerRow: r, columns: map };
  }
  return null;
}

/**
 * Membaca workbook Excel dan mengembalikan baris mentah (belum divalidasi).
 */
export async function parseInventoryWorkbook(buffer) {
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(buffer);
  } catch {
    throw httpError(400, "File tidak dapat dibaca. Pastikan file berformat Excel (.xlsx).");
  }

  let found = null;
  let sheet = null;
  for (const ws of workbook.worksheets) {
    const header = detectHeader(ws);
    if (header) {
      found = header;
      sheet = ws;
      break;
    }
  }
  if (!found) {
    throw httpError(
      400,
      'Kolom "Nama Barang" (atau "Uraian Barang") tidak ditemukan. Gunakan template impor yang disediakan.'
    );
  }

  const rows = [];
  for (let r = found.headerRow + 1; r <= sheet.rowCount; r++) {
    const row = sheet.getRow(r);
    const get = (field) => {
      if (found.columns[field] === undefined) return "";
      const cell = row.getCell(found.columns[field]);
      // Sel lanjutan dari merge cell mengembalikan nilai sel induknya; abaikan agar baris tidak terhitung ganda
      if (cell.isMerged && cell.master && cell.master.address !== cell.address) return "";
      return cleanText(cell.value);
    };

    const raw = {
      row_number: r,
      item_name: get("item_name"),
      category_name: get("category_name"),
      item_condition: get("item_condition"),
      availability_status: get("availability_status"),
      is_active: get("is_active"),
    };

    // Lewati baris yang benar-benar kosong (mis. baris sisa merge cell)
    if (!raw.item_name && !raw.category_name && !raw.item_condition && !raw.availability_status) continue;
    rows.push(raw);
  }

  if (rows.length > MAX_IMPORT_ROWS) {
    throw httpError(400, `File berisi ${rows.length} baris. Maksimal ${MAX_IMPORT_ROWS} baris per impor.`);
  }

  return {
    sheetName: sheet.name,
    headerRow: found.headerRow,
    recognizedColumns: Object.keys(found.columns),
    rows,
  };
}

/**
 * Validasi satu baris -> { data, errors }
 */
function validateRow(raw, defaultCategoryName) {
  const errors = [];

  const item_name = raw.item_name;
  if (!item_name) errors.push("Nama barang kosong");
  else if (item_name.length < 2) errors.push("Nama barang minimal 2 karakter");
  else if (item_name.length > 150) errors.push(`Nama barang terlalu panjang (${item_name.length}/150 karakter)`);

  const category_name = raw.category_name || defaultCategoryName || "";
  if (!category_name) errors.push("Kategori kosong dan kategori default belum dipilih");
  else if (category_name.length > 100) errors.push("Nama kategori maksimal 100 karakter");

  let item_condition = "good";
  if (raw.item_condition) {
    item_condition = CONDITION_INPUT[normalizeKey(raw.item_condition)];
    if (!item_condition) errors.push(`Kondisi "${raw.item_condition}" tidak dikenal (Baik / Rusak Ringan / Rusak Berat)`);
  }

  let availability_status = "available";
  if (raw.availability_status) {
    availability_status = STATUS_INPUT[normalizeKey(raw.availability_status)];
    if (!availability_status) {
      errors.push(`Status "${raw.availability_status}" tidak dikenal (Tersedia / Perbaikan / Tidak Tersedia)`);
    } else if (availability_status === "borrowed") {
      errors.push('Status "Dipinjam" tidak bisa diimpor; status ini hanya diatur lewat serah terima');
    }
  }

  let is_active = true;
  if (raw.is_active) {
    is_active = ACTIVE_INPUT[normalizeKey(raw.is_active)];
    if (is_active === undefined) errors.push(`Nilai Aktif "${raw.is_active}" tidak dikenal (Ya / Tidak)`);
  }

  return {
    data: { item_name, category_name, item_condition, availability_status, is_active },
    errors,
  };
}

/**
 * Memeriksa (dryRun = true) atau menyimpan (dryRun = false) data inventaris dari file Excel.
 *
 * - Baris valid disimpan dalam satu transaksi; baris error tidak disimpan dan dilaporkan.
 * - Kategori yang belum ada dibuat otomatis (pencocokan nama tidak peka huruf besar/kecil).
 * - skipExisting = true: barang dengan nama + kategori yang sama persis dengan data di database
 *   dilewati agar impor ulang file yang sama tidak menggandakan data.
 */
export async function importInventoryFromExcel({
  buffer,
  defaultCategoryId = null,
  skipExisting = true,
  dryRun = true,
  actorUserId = null,
  actorName = "Tendik",
}) {
  if (!buffer || buffer.length === 0) throw httpError(400, "File Excel wajib diunggah");

  const parsed = await parseInventoryWorkbook(buffer);

  let defaultCategoryName = null;
  if (defaultCategoryId !== null && defaultCategoryId !== undefined && defaultCategoryId !== "") {
    const category = await inventoryService.getCategoryById(Number(defaultCategoryId));
    if (!category) throw httpError(400, "Kategori default tidak ditemukan");
    defaultCategoryName = category.category_name;
  }

  const { rows: catRows } = await db.query("SELECT category_id, category_name FROM item_categories");
  const categoryByKey = new Map(catRows.map((c) => [c.category_name.trim().toLowerCase(), c]));

  const { rows: existingRows } = await db.query(
    `SELECT LOWER(TRIM(i.item_name)) AS name_key, LOWER(TRIM(c.category_name)) AS cat_key
       FROM items i JOIN item_categories c ON c.category_id = i.category_id`
  );
  const existingKeys = new Set(existingRows.map((r) => `${r.cat_key}::${r.name_key}`));

  const results = parsed.rows.map((raw) => {
    const { data, errors } = validateRow(raw, defaultCategoryName);
    let status = errors.length > 0 ? "error" : "ready";
    let note = errors.join("; ");

    if (status === "ready") {
      const key = `${data.category_name.toLowerCase()}::${data.item_name.toLowerCase()}`;
      if (skipExisting && existingKeys.has(key)) {
        status = "skipped";
        note = "Sudah ada di inventaris (nama & kategori sama)";
      }
    }

    const catKey = data.category_name.toLowerCase();
    return {
      row_number: raw.row_number,
      ...data,
      is_new_category: Boolean(data.category_name) && !categoryByKey.has(catKey),
      status,
      note,
    };
  });

  const toInsert = results.filter((r) => r.status === "ready");
  const newCategoryNames = [
    ...new Map(
      toInsert.filter((r) => r.is_new_category).map((r) => [r.category_name.toLowerCase(), r.category_name])
    ).values(),
  ];

  const summary = {
    total_rows: results.length,
    ready: toInsert.length,
    skipped: results.filter((r) => r.status === "skipped").length,
    errors: results.filter((r) => r.status === "error").length,
    new_categories: newCategoryNames,
  };

  const base = {
    sheet_name: parsed.sheetName,
    header_row: parsed.headerRow,
    recognized_columns: parsed.recognizedColumns,
    summary,
    rows: results,
  };

  if (dryRun) return { ...base, imported: 0, dry_run: true };
  if (toInsert.length === 0) return { ...base, imported: 0, dry_run: false, item_ids: [] };

  const client = await db.connect();
  try {
    await client.query("BEGIN");

    // Buat kategori baru (aman terhadap kategori yang dibuat bersamaan)
    for (const name of newCategoryNames) {
      const { rows } = await client.query(
        `INSERT INTO item_categories (category_name) VALUES ($1)
         ON CONFLICT (category_name) DO UPDATE SET category_name = EXCLUDED.category_name
         RETURNING category_id, category_name`,
        [name]
      );
      categoryByKey.set(name.toLowerCase(), rows[0]);
    }

    const itemIds = [];
    for (const r of toInsert) {
      const category = categoryByKey.get(r.category_name.toLowerCase());
      const { rows } = await client.query(
        `INSERT INTO items (category_id, item_name, item_condition, availability_status, is_active)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING item_id`,
        [category.category_id, r.item_name, r.item_condition, r.availability_status, r.is_active]
      );
      r.item_id = rows[0].item_id;
      r.status = "imported";
      itemIds.push(rows[0].item_id);
    }

    await client.query(
      `INSERT INTO audit_logs (actor_user_id, action_type, entity_type, entity_id, details)
       VALUES ($1, 'import_items', 'item', 0, $2)`,
      [
        actorUserId,
        JSON.stringify({
          actor_name: actorName,
          imported: itemIds.length,
          skipped: summary.skipped,
          errors: summary.errors,
          new_categories: newCategoryNames,
          item_ids: itemIds,
        }),
      ]
    );

    await client.query("COMMIT");
    return { ...base, imported: itemIds.length, dry_run: false, item_ids: itemIds };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/**
 * loanExcelService.js — Ekspor laporan Riwayat Peminjaman (pinjaman yang sudah dikembalikan)
 * ke Excel (.xlsx) untuk Tendik & Kadep. Filter sama dengan tab "Riwayat peminjaman":
 * pencarian, ketepatan waktu, kondisi pengembalian, dan pengelompokan (barang / peminjam).
 */

import ExcelJS from "exceljs";
import { getLoanHistory } from "./loanService.js";
import { CONDITION_LABELS, styleHeaderRow, toWibExcelDate } from "./inventoryExcelService.js";

const PUNCTUALITY_LABELS = { all: "Semua", on_time: "Tepat waktu", late: "Terlambat" };
const CONDITION_FILTER_LABELS = { all: "Semua", good: "Kondisi baik", damaged: "Kondisi rusak" };
const GROUP_LABELS = { item: "Barang", borrower: "Peminjam" };

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

const wibStamp = (date) =>
  new Intl.DateTimeFormat("id-ID", {
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Asia/Jakarta",
  }).format(date);

/**
 * Menerapkan filter & urutan yang sama dengan halaman Riwayat Peminjaman.
 */
export function filterAndSortLoanHistory(loans, { punctuality = "all", condition = "all", groupBy = "item" } = {}) {
  const filtered = loans.filter((loan) => {
    const late = Number(loan.late_days) > 0;
    if (punctuality === "on_time" && late) return false;
    if (punctuality === "late" && !late) return false;
    if (condition === "good" && loan.return_condition !== "good") return false;
    if (condition === "damaged" && loan.return_condition === "good") return false;
    return true;
  });

  const key = groupBy === "borrower" ? "borrower_name" : "item_name";
  return filtered.sort(
    (a, b) =>
      String(a[key] || "").localeCompare(String(b[key] || ""), "id") ||
      new Date(b.returned_at) - new Date(a.returned_at)
  );
}

export async function exportLoanHistoryToExcel(
  { search = "", punctuality = "all", condition = "all", groupBy = "item" } = {},
  { exportedBy = "-", now = new Date() } = {}
) {
  if (!PUNCTUALITY_LABELS[punctuality]) throw httpError(400, "Filter ketepatan waktu tidak valid");
  if (!CONDITION_FILTER_LABELS[condition]) throw httpError(400, "Filter kondisi tidak valid");
  if (!GROUP_LABELS[groupBy]) throw httpError(400, "Pengelompokan harus 'item' atau 'borrower'");

  const all = await getLoanHistory({ search, sortBy: "returned_at", sortOrder: "desc" });
  const loans = filterAndSortLoanHistory(all, { punctuality, condition, groupBy });

  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Enventory UNP";
  workbook.created = now;

  // ---------- Sheet 1: Ringkasan ----------
  const summary = workbook.addWorksheet("Ringkasan");
  summary.columns = [{ width: 32 }, { width: 16 }, { width: 16 }, { width: 16 }, { width: 18 }];
  summary.mergeCells("A1:E1");
  summary.getCell("A1").value = "LAPORAN RIWAYAT PEMINJAMAN — DEPARTEMEN BAHASA INGGRIS UNP";
  summary.getCell("A1").font = { bold: true, size: 14, color: { argb: "FF1E3F70" } };

  const filterText = [
    `Ketepatan: ${PUNCTUALITY_LABELS[punctuality]}`,
    `Kondisi: ${CONDITION_FILTER_LABELS[condition]}`,
    `Dikelompokkan per ${GROUP_LABELS[groupBy]}`,
    search && String(search).trim() ? `Pencarian: "${String(search).trim()}"` : null,
  ]
    .filter(Boolean)
    .join(" • ");

  const lateLoans = loans.filter((l) => Number(l.late_days) > 0);
  const totalLateDays = lateLoans.reduce((s, l) => s + Number(l.late_days || 0), 0);
  const meta = [
    ["Tanggal laporan", `${wibStamp(now)} WIB`],
    ["Diekspor oleh", exportedBy],
    ["Filter", filterText],
    ["Jumlah peminjaman", loans.length],
    ["Tepat waktu", loans.length - lateLoans.length],
    ["Terlambat", lateLoans.length],
    ["Total hari keterlambatan", totalLateDays],
    ["Dikembalikan kondisi baik", loans.filter((l) => l.return_condition === "good").length],
    ["Dikembalikan rusak", loans.filter((l) => l.return_condition !== "good").length],
  ];
  meta.forEach(([k, v], i) => {
    const r = 3 + i;
    summary.getRow(r).values = [k, v];
    summary.getCell(`A${r}`).font = { bold: true, color: { argb: "FF64748B" } };
    summary.mergeCells(`B${r}:E${r}`);
    summary.getCell(`B${r}`).alignment = { horizontal: "left" };
  });

  // Rekap per barang / peminjam sesuai pengelompokan
  const groupKey = groupBy === "borrower" ? "borrower_name" : "item_name";
  const groups = new Map();
  for (const l of loans) {
    const g = groups.get(l[groupKey]) || { total: 0, onTime: 0, late: 0, lateDays: 0, damaged: 0 };
    g.total += 1;
    if (Number(l.late_days) > 0) {
      g.late += 1;
      g.lateDays += Number(l.late_days);
    } else {
      g.onTime += 1;
    }
    if (l.return_condition !== "good") g.damaged += 1;
    groups.set(l[groupKey], g);
  }

  let r = 3 + meta.length + 1;
  summary.getCell(`A${r}`).value = `Rekap per ${GROUP_LABELS[groupBy]}`;
  summary.getCell(`A${r}`).font = { bold: true, size: 12, color: { argb: "FF1E3F70" } };
  r += 1;
  const header = summary.getRow(r);
  header.values = [GROUP_LABELS[groupBy], "Jumlah Pinjam", "Tepat Waktu", "Terlambat", "Kembali Rusak"];
  styleHeaderRow(header);
  for (const [name, g] of groups) {
    r += 1;
    summary.getRow(r).values = [name, g.total, g.onTime, g.late, g.damaged];
  }

  // ---------- Sheet 2: Riwayat Peminjaman ----------
  const list = workbook.addWorksheet("Riwayat Peminjaman", { views: [{ state: "frozen", ySplit: 1 }] });
  list.columns = [
    { header: "No", key: "no", width: 6 },
    { header: "ID Pinjam", key: "loan_id", width: 10 },
    { header: "Nama Barang", key: "item_name", width: 34 },
    { header: "Kategori", key: "category_name", width: 20 },
    { header: "Peminjam", key: "borrower_name", width: 26 },
    { header: "Email Peminjam", key: "borrower_email", width: 30 },
    { header: "Diserahkan", key: "handover_at", width: 18 },
    { header: "Jatuh Tempo", key: "due_at", width: 18 },
    { header: "Dikembalikan", key: "returned_at", width: 18 },
    { header: "Ketepatan", key: "punctuality", width: 14 },
    { header: "Hari Terlambat", key: "late_days", width: 14 },
    { header: "Kondisi Kembali", key: "return_condition", width: 16 },
    { header: "Catatan", key: "notes", width: 40 },
  ];
  styleHeaderRow(list.getRow(1));

  loans.forEach((l, i) => {
    const late = Number(l.late_days) > 0;
    const row = list.addRow({
      no: i + 1,
      loan_id: l.loan_id,
      item_name: l.item_name,
      category_name: l.category_name,
      borrower_name: l.borrower_name,
      borrower_email: l.borrower_email,
      handover_at: toWibExcelDate(l.handover_at),
      due_at: toWibExcelDate(l.due_at),
      returned_at: toWibExcelDate(l.returned_at),
      punctuality: late ? "Terlambat" : "Tepat waktu",
      late_days: Number(l.late_days || 0),
      return_condition: CONDITION_LABELS[l.return_condition] || l.return_condition,
      notes: l.notes || "",
    });
    for (const k of ["handover_at", "due_at", "returned_at"]) row.getCell(k).numFmt = "dd/mm/yyyy hh:mm";
    row.alignment = { vertical: "top", wrapText: true };
    if (late) row.getCell("punctuality").font = { bold: true, color: { argb: "FFB91C1C" } };
  });
  if (loans.length > 0) list.autoFilter = { from: "A1", to: `M${1 + loans.length}` };

  const datePart = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta" }).format(now);
  const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
  return { buffer, filename: `riwayat-peminjaman-${datePart}.xlsx`, count: loans.length };
}

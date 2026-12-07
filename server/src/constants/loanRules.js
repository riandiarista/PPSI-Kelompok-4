// Aturan pengajuan peminjaman. Ubah angka di sini kalau kebijakan departemen berbeda.
export const LOAN_RULES = Object.freeze({
  // Lama peminjaman maksimal dalam satu pengajuan (hari)
  MAX_DURATION_DAYS: 7,
  // Seberapa jauh ke depan barang boleh dipesan (hari dari hari ini)
  MAX_ADVANCE_DAYS: 30,
  // Panjang maksimal isian keperluan
  MAX_PURPOSE_LENGTH: 500,
});

// Semua tanggal peminjaman dihitung dalam WIB (UTC+7, tanpa daylight saving)
export const WIB_OFFSET = "+07:00";

// Batas pengembalian: jam berapa (WIB) pada hari terakhir peminjaman (Hari H)
export const RETURN_DEADLINE_HOUR_WIB = 16;

/**
 * Jatuh tempo pengembalian dari batas akhir rentang pinjam.
 *
 * planned_end_at bersifat eksklusif (00:00 WIB hari SETELAH hari terakhir), jadi
 * hari terakhir = tanggal WIB dari (planned_end_at - 1 ms). Jatuh tempo = hari itu
 * pukul RETURN_DEADLINE_HOUR_WIB:00 WIB, bukan 00:00 hari berikutnya.
 *
 * Contoh: pinjam 23 Nov selama 3 hari -> planned_end_at 26 Nov 00:00 WIB
 *         -> jatuh tempo 25 Nov 16:00 WIB (= 2026-11-25T09:00:00Z).
 */
export function dueAtFromPlannedEnd(plannedEndAt) {
  const endMs = new Date(plannedEndAt).getTime();
  if (!Number.isFinite(endMs)) throw new Error("planned_end_at tidak valid");
  const lastDayWib = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta" }).format(new Date(endMs - 1));
  const hh = String(RETURN_DEADLINE_HOUR_WIB).padStart(2, "0");
  return new Date(`${lastDayWib}T${hh}:00:00${WIB_OFFSET}`);
}

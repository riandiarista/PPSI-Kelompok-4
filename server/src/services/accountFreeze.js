// Helper status freeze akun (#48).
// Akun dianggap beku selama frozen_until masih di masa depan. Pengecekan dilakukan
// di SQL (NOW()) agar tidak bergantung pada jam server Node.

// Ekspresi SQL boolean untuk dipakai di SELECT. Alias tabel users harus "u".
export const IS_FROZEN_SQL = "(u.frozen_until IS NOT NULL AND u.frozen_until > NOW())";

const MAX_FREEZE_DAYS = 365;

function formatTanggal(value) {
  return new Intl.DateTimeFormat("id-ID", {
    dateStyle: "long",
    timeStyle: "short",
    timeZone: "Asia/Jakarta",
  }).format(new Date(value));
}

/** Pesan untuk pengguna yang mencoba login / memakai token saat akunnya dibekukan. */
export function frozenMessage(user) {
  const sampai = user.frozen_until ? ` sampai ${formatTanggal(user.frozen_until)} WIB` : "";
  const alasan = user.frozen_reason ? ` Alasan: ${user.frozen_reason}.` : "";
  return `Akun Anda dibekukan sementara${sampai}.${alasan} Hubungi Tendik jika ada pertanyaan.`;
}

/**
 * Validasi input freeze dari Tendik. Mengembalikan { until, reason } atau { error }.
 */
export function parseFreezeInput(body, now = new Date()) {
  const reason = String(body?.reason || "").trim();
  const rawUntil = body?.until;

  if (!rawUntil) {
    return { error: "Tanggal berakhirnya pembekuan wajib diisi" };
  }
  const until = new Date(rawUntil);
  if (Number.isNaN(until.getTime())) {
    return { error: "Format tanggal berakhir pembekuan tidak valid" };
  }
  if (until.getTime() <= now.getTime()) {
    return { error: "Tanggal berakhir pembekuan harus di masa depan" };
  }
  const maxUntil = now.getTime() + MAX_FREEZE_DAYS * 24 * 60 * 60 * 1000;
  if (until.getTime() > maxUntil) {
    return { error: `Pembekuan sementara maksimal ${MAX_FREEZE_DAYS} hari. Gunakan "Nonaktifkan" untuk penonaktifan permanen.` };
  }
  if (reason.length < 5) {
    return { error: "Alasan pembekuan wajib diisi minimal 5 karakter" };
  }
  return { until, reason };
}

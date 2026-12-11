import db from "../../src/config/db.js";
import { getActiveRewardPeriod, todayWib } from "../../src/services/loanService.js";

/**
 * Pastikan ada periode reward aktif hari ini agar pengajuan peminjaman diterima.
 * Bila belum ada, buat periode sementara (mode manual agar tidak ditutup cron)
 * dan kembalikan fungsi pembersih untuk menghapusnya.
 */
export async function ensureActivePeriod() {
  if (await getActiveRewardPeriod()) return async () => {};

  const today = todayWib();
  const { rows: [period] } = await db.query(
    `INSERT INTO reward_periods (period_name, started_at, ended_at, is_active, finalization_mode)
     VALUES ($1, $2::date, $2::date + 30, TRUE, 'manual')
     RETURNING period_id`,
    [`Periode Test ${Date.now()}`, today]
  );
  return async () => {
    await db.query("DELETE FROM reward_periods WHERE period_id = $1", [period.period_id]);
  };
}

/**
 * rewardAdminService.js — Pengelolaan aturan poin & reward oleh Kadep (UC-03)
 *
 * Tanggung jawab:
 *  - Menampilkan aturan perhitungan poin & ambang level (pengubahan: pointSettingsService).
 *  - CRUD definisi reward (tabel rewards).
 *  - Membuat, mengubah, dan menghapus periode reward yang kosong.
 *  - Papan peringkat poin peminjam dalam rentang periode.
 *  - Menetapkan pemenang, menutup periode, dan mereset poin.
 *
 * Setiap perubahan dicatat ke audit_logs.
 */

import db from "../config/db.js";
import { ROLES } from "../constants/roles.js";
import { getPointSettings, describeSettings } from "./pointSettingsService.js";
import { enqueueRewardWinnerNotification } from "./rewardWinnerNotificationService.js";

const RESET_CONFIRMATION = "KONFIRMASI RESET";
const DEFAULT_REWARD = "Peminjam Paling Disiplin";

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function parseId(value, label) {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0 || id > 2147483647) throw httpError(400, `${label} tidak valid`);
  return id;
}

function parseText(value, label, { required = false, max = 150 } = {}) {
  if (value === undefined || value === null) {
    if (required) throw httpError(400, `${label} wajib diisi`);
    return null;
  }
  if (typeof value !== "string") throw httpError(400, `${label} tidak valid`);
  const text = value.trim();
  if (required && !text) throw httpError(400, `${label} wajib diisi`);
  if (text.length > max) throw httpError(400, `${label} maksimal ${max} karakter`);
  return text || null;
}

function parseDate(value, label) {
  if (
    typeof value !== "string"
    || !/^\d{4}-\d{2}-\d{2}$/.test(value)
    || Number.isNaN(new Date(`${value}T00:00:00Z`).getTime())
    || new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value
  ) {
    throw httpError(400, `Format ${label} tidak valid (gunakan YYYY-MM-DD)`);
  }
  return value;
}

async function writeAudit(client, actorId, actionType, entityType, entityId, details) {
  await client.query(
    `INSERT INTO audit_logs (actor_user_id, action_type, entity_type, entity_id, details)
     VALUES ($1, $2, $3, $4, $5)`,
    [actorId, actionType, entityType, entityId, JSON.stringify(details)]
  );
}

// ─── Aturan poin ────────────────────────────────────────────────────────────

export async function getPointRules() {
  return describeSettings(await getPointSettings());
}

// ─── Definisi reward ────────────────────────────────────────────────────────

export async function listRewards() {
  const { rows } = await db.query(
    `SELECT r.reward_id, r.reward_name, r.description, r.created_at,
            COUNT(ra.award_id)::int AS award_count
       FROM rewards r
       LEFT JOIN reward_awards ra ON ra.reward_id = r.reward_id
      GROUP BY r.reward_id
      ORDER BY r.reward_id ASC`
  );
  return rows;
}

export async function createReward(actorId, body = {}) {
  const name = parseText(body.reward_name, "Nama reward", { required: true });
  const description = parseText(body.description, "Deskripsi", { max: 1000 });

  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(
      `INSERT INTO rewards (reward_name, description) VALUES ($1, $2)
       RETURNING reward_id, reward_name, description, created_at`,
      [name, description]
    );
    await writeAudit(client, actorId, "create_reward", "reward", rows[0].reward_id, { reward_name: name });
    await client.query("COMMIT");
    return { ...rows[0], award_count: 0 };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function updateReward(actorId, rewardId, body = {}) {
  const id = parseId(rewardId, "ID reward");
  const name = parseText(body.reward_name, "Nama reward", { required: true });
  const description = parseText(body.description, "Deskripsi", { max: 1000 });

  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(
      `UPDATE rewards SET reward_name = $1, description = $2 WHERE reward_id = $3
       RETURNING reward_id, reward_name, description, created_at`,
      [name, description, id]
    );
    if (rows.length === 0) throw httpError(404, "Reward tidak ditemukan");
    await writeAudit(client, actorId, "update_reward", "reward", id, { reward_name: name });
    await client.query("COMMIT");
    return rows[0];
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function deleteReward(actorId, rewardId) {
  const id = parseId(rewardId, "ID reward");
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const { rows: used } = await client.query(
      "SELECT 1 FROM reward_awards WHERE reward_id = $1 LIMIT 1",
      [id]
    );
    if (used.length > 0) {
      throw httpError(409, "Reward sudah pernah diberikan, tidak dapat dihapus");
    }
    const { rows } = await client.query(
      "DELETE FROM rewards WHERE reward_id = $1 RETURNING reward_name",
      [id]
    );
    if (rows.length === 0) throw httpError(404, "Reward tidak ditemukan");
    await writeAudit(client, actorId, "delete_reward", "reward", id, { reward_name: rows[0].reward_name });
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

// ─── Periode reward ─────────────────────────────────────────────────────────

const PERIOD_ACTIVITY = `
  SELECT 1
    FROM (
      SELECT created_at AS occurred_at FROM point_transactions WHERE transaction_type <> 'period_reset'
      UNION ALL
      SELECT handover_at FROM loan_transactions
      UNION ALL
      SELECT confirmed_at FROM return_inspections
    ) activity
   WHERE activity.occurred_at >= rp.started_at::timestamp AT TIME ZONE 'Asia/Jakarta'
     AND activity.occurred_at < LEAST((rp.ended_at + 1)::timestamp AT TIME ZONE 'Asia/Jakarta', rp.finalized_at)
`;

const PERIOD_DELETE_BLOCK_REASON = `CASE
  WHEN EXISTS (${PERIOD_ACTIVITY}) THEN 'Periode sudah memiliki transaksi poin atau peminjaman'
  WHEN EXISTS (SELECT 1 FROM reward_awards ra WHERE ra.period_id = rp.period_id)
    THEN 'Periode sudah memiliki penghargaan'
  WHEN EXISTS (
    SELECT 1 FROM audit_logs al
     WHERE al.entity_type = 'reward_period' AND al.entity_id = rp.period_id
       AND al.action_type = 'finalize_reward_period' AND (al.details->>'users_reset')::int > 0
  ) THEN 'Periode sudah mencatat reset poin'
END`;

async function lockPeriodActivity(client) {
  // Urutan penulisan pengembalian adalah inspeksi, peminjaman, lalu transaksi poin.
  await client.query("LOCK TABLE return_inspections, loan_transactions, point_transactions IN SHARE MODE");
}

function parsePeriodBody(body = {}) {
  const name = parseText(body.period_name, "Nama periode", { required: true });
  const startedAt = parseDate(body.started_at, "tanggal mulai");
  const endedAt = parseDate(body.ended_at, "tanggal selesai");
  if (endedAt < startedAt) throw httpError(400, "Tanggal selesai tidak boleh sebelum tanggal mulai");
  const isActive = body.is_active === undefined ? true : body.is_active === true;
  const mode = body.finalization_mode ?? "automatic";
  if (mode !== "automatic" && mode !== "manual") {
    throw httpError(400, "Metode penetapan pemenang tidak valid");
  }
  return { name, startedAt, endedAt, isActive, mode };
}

/**
 * Tolak periode yang rentang tanggalnya (inklusif) beririsan dengan periode lain.
 * Periode yang ditutup lebih awal dianggap berakhir pada tanggal penutupannya (WIB).
 * Pemanggil wajib sudah mengunci tabel reward_periods agar tidak terjadi race.
 */
async function assertNoOverlappingPeriod(client, startedAt, endedAt, excludeId = null) {
  const { rows } = await client.query(
    `SELECT period_name, started_at::text, effective_end::text AS ended_at
       FROM (
         SELECT period_id, period_name, started_at,
                CASE WHEN finalized_at IS NULL THEN ended_at
                     ELSE LEAST(ended_at, (finalized_at AT TIME ZONE 'Asia/Jakarta')::date)
                END AS effective_end
           FROM reward_periods
       ) rp
      WHERE ($3::int IS NULL OR period_id <> $3)
        AND started_at <= $2::date
        AND effective_end >= $1::date
      ORDER BY started_at
      LIMIT 1`,
    [startedAt, endedAt, excludeId]
  );
  if (rows.length) {
    const c = rows[0];
    throw httpError(
      409,
      `Rentang tanggal bertabrakan dengan periode "${c.period_name}" (${c.started_at} s.d. ${c.ended_at})`
    );
  }
}

export async function createPeriod(actorId, body) {
  const p = parsePeriodBody(body);
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    await client.query("LOCK TABLE reward_periods IN SHARE ROW EXCLUSIVE MODE");
    await assertNoOverlappingPeriod(client, p.startedAt, p.endedAt);
    const { rows } = await client.query(
      `INSERT INTO reward_periods (period_name, started_at, ended_at, is_active, finalization_mode)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING period_id, period_name, started_at::text, ended_at::text, is_active, finalization_mode, created_at`,
      [p.name, p.startedAt, p.endedAt, p.isActive, p.mode]
    );
    await writeAudit(client, actorId, "create_reward_period", "reward_period", rows[0].period_id, {
      period_name: p.name, started_at: p.startedAt, ended_at: p.endedAt, is_active: p.isActive, finalization_mode: p.mode,
    });
    await client.query("COMMIT");
    return { ...rows[0], awards: [] };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function updatePeriod(actorId, periodId, body) {
  const id = parseId(periodId, "ID periode");
  const p = parsePeriodBody(body);
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    await client.query("LOCK TABLE reward_periods IN SHARE ROW EXCLUSIVE MODE");
    const { rows: [period] } = await client.query(
      "SELECT started_at::text, ended_at::text, finalized_at FROM reward_periods WHERE period_id = $1 FOR UPDATE",
      [id]
    );
    if (!period) throw httpError(404, "Periode tidak ditemukan");
    if (period.finalized_at) throw httpError(409, "Periode yang sudah ditetapkan tidak dapat diubah");
    await assertNoOverlappingPeriod(client, p.startedAt, p.endedAt, id);

    if (period.started_at !== p.startedAt || period.ended_at !== p.endedAt) {
      await lockPeriodActivity(client);
      const { rowCount } = await client.query(
        `SELECT 1 FROM reward_periods rp WHERE rp.period_id = $1 AND EXISTS (
           ${PERIOD_ACTIVITY}
           AND (activity.occurred_at < $2::date::timestamp AT TIME ZONE 'Asia/Jakarta'
                OR activity.occurred_at >= ($3::date + 1)::timestamp AT TIME ZONE 'Asia/Jakarta')
         )`,
        [id, p.startedAt, p.endedAt]
      );
      if (rowCount) throw httpError(409, "Rentang tanggal harus tetap mencakup transaksi yang sudah tercatat");
    }

    const { rows } = await client.query(
      `UPDATE reward_periods
          SET period_name = $1, started_at = $2, ended_at = $3, is_active = $4,
              finalization_mode = COALESCE($5, finalization_mode)
        WHERE period_id = $6
       RETURNING period_id, period_name, started_at::text, ended_at::text, is_active, finalization_mode, created_at`,
      [p.name, p.startedAt, p.endedAt, p.isActive, body.finalization_mode == null ? null : p.mode, id]
    );
    await writeAudit(client, actorId, "update_reward_period", "reward_period", id, {
      period_name: p.name, started_at: p.startedAt, ended_at: p.endedAt, is_active: p.isActive,
      finalization_mode: rows[0].finalization_mode,
    });
    await client.query("COMMIT");
    return rows[0];
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function deletePeriod(actorId, periodId) {
  const id = parseId(periodId, "ID periode");
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    await client.query("LOCK TABLE reward_periods IN ROW EXCLUSIVE MODE");
    const { rows: [period] } = await client.query(
      `SELECT period_name, started_at::text, ended_at::text
         FROM reward_periods WHERE period_id = $1 FOR UPDATE`,
      [id]
    );
    if (!period) throw httpError(404, "Periode tidak ditemukan");

    await lockPeriodActivity(client);
    const { rows: [{ delete_block_reason }] } = await client.query(
      `SELECT ${PERIOD_DELETE_BLOCK_REASON} AS delete_block_reason FROM reward_periods rp WHERE rp.period_id = $1`,
      [id]
    );
    if (delete_block_reason) throw httpError(409, `${delete_block_reason}. Periode tidak dapat dihapus.`);

    await client.query("DELETE FROM reward_periods WHERE period_id = $1", [id]);
    await writeAudit(client, actorId, "delete_reward_period", "reward_period", id, period);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

// ─── Papan peringkat ────────────────────────────────────────────────────────

/**
 * Peringkat peminjam berdasarkan total poin yang diperoleh selama periode
 * (tanggal dihitung dalam WIB, inklusif tanggal selesai).
 */
export async function getPeriodLeaderboard(periodId, { limit = 20 } = {}) {
  const id = parseId(periodId, "ID periode");
  const max = Math.min(100, Math.max(1, Math.floor(Number(limit)) || 20));

  const { rows: periodRows } = await db.query(
    `SELECT rp.period_id, rp.period_name, rp.started_at::text, rp.ended_at::text,
            rp.is_active, rp.finalized_at::text, ${PERIOD_DELETE_BLOCK_REASON} AS delete_block_reason
       FROM reward_periods rp WHERE rp.period_id = $1`,
    [id]
  );
  if (periodRows.length === 0) throw httpError(404, "Periode tidak ditemukan");

  return {
    period: periodRows[0],
    leaderboard: (await queryPeriodRanking(db, id, max)).map((r, idx) => ({ rank: idx + 1, ...r })),
  };
}

async function queryPeriodRanking(client, periodId, limit, userId = null) {
  const { rows } = await client.query(
    `SELECT u.user_id,
            u.full_name,
            u.email,
            COALESCE(SUM(pt.points_delta), 0)::int                              AS period_points,
            COUNT(pt.point_transaction_id) FILTER (WHERE pt.points_delta > 0)::int AS positive_count,
            COUNT(pt.point_transaction_id) FILTER (WHERE pt.points_delta < 0)::int AS negative_count,
            COALESCE(ug.point_balance, 0)                                       AS current_points,
            COALESCE(ug.discipline_level, 'beginner')                           AS discipline_level
       FROM reward_periods rp
       JOIN users u ON u.deleted_at IS NULL AND ($4::int IS NULL OR u.user_id = $4)
       JOIN roles ro ON ro.role_id = u.role_id AND ro.role_name = $1
       JOIN point_transactions pt
         ON pt.user_id = u.user_id
        AND pt.transaction_type <> 'period_reset'
        AND pt.created_at >= rp.started_at::timestamp AT TIME ZONE 'Asia/Jakarta'
        AND pt.created_at < LEAST(
          (rp.ended_at + 1)::timestamp AT TIME ZONE 'Asia/Jakarta',
          rp.finalized_at
        )
       LEFT JOIN user_gamifications ug ON ug.user_id = u.user_id
      WHERE rp.period_id = $2
      GROUP BY u.user_id, ug.point_balance, ug.discipline_level
      ORDER BY period_points DESC, positive_count DESC, u.full_name ASC, u.user_id ASC
      LIMIT $3`,
    [ROLES.PEMINJAM, periodId, limit, userId]
  );

  return rows;
}

// ─── Penghargaan ────────────────────────────────────────────────────────────

export async function giveAward(actorId, periodId, body = {}) {
  return finalizePeriod(parseId(periodId, "ID periode"), {
    actorId,
    rewardId: body.reward_id == null ? null : parseId(body.reward_id, "Reward"),
    userId: parseId(body.user_id, "Penerima"),
    note: parseText(body.note, "Catatan", { max: 500 }),
    confirmation: body.confirmation,
  });
}

export async function finalizeExpiredRewardPeriods() {
  const { rows } = await db.query(
    `SELECT period_id FROM reward_periods
      WHERE is_active AND finalization_mode = 'automatic'
        AND ended_at < (clock_timestamp() AT TIME ZONE 'Asia/Jakarta')::date
      ORDER BY ended_at, period_id`
  );
  for (const { period_id: id } of rows) {
    try {
      await finalizePeriod(id);
    } catch (err) {
      console.error(`Gagal menetapkan pemenang periode ${id}:`, err.message);
    }
  }
}

async function finalizePeriod(periodId, manual = null) {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    await client.query("LOCK TABLE reward_periods IN ROW EXCLUSIVE MODE");
    const { rows: [period] } = await client.query(
      `SELECT period_name, is_active, finalization_mode, finalized_at,
              ended_at < (clock_timestamp() AT TIME ZONE 'Asia/Jakarta')::date AS has_ended
         FROM reward_periods WHERE period_id = $1 FOR UPDATE`,
      [periodId]
    );

    if (!manual && (!period?.is_active || period.finalization_mode !== "automatic" || !period.has_ended)) {
      await client.query("ROLLBACK");
      return;
    }
    if (!period) throw httpError(404, "Periode tidak ditemukan");
    if (!period.is_active || period.finalized_at) throw httpError(409, "Periode sudah ditutup atau tidak aktif");
    if (manual && !period.has_ended && manual.confirmation !== RESET_CONFIRMATION) {
      throw httpError(400, `Ketik "${RESET_CONFIRMATION}" untuk menutup periode lebih awal`);
    }

    // Pengembalian memperbarui gamifikasi sebelum mencatat transaksi poin.
    // Tunggu penulisan yang sedang berjalan sebelum mengambil skor dan mereset saldo.
    await client.query("LOCK TABLE user_gamifications IN SHARE ROW EXCLUSIVE MODE");
    const { rows: [closed] } = await client.query(
      `UPDATE reward_periods SET is_active = FALSE, finalized_at = clock_timestamp()
        WHERE period_id = $1 RETURNING finalized_at`,
      [periodId]
    );
    const [winner] = await queryPeriodRanking(client, periodId, 1, manual?.userId);
    if (manual && !winner) throw httpError(400, "Penerima harus terdaftar di papan peringkat periode");
    const award = winner ? await savePeriodWinner(client, periodId, winner, manual) : null;

    await client.query(
      `INSERT INTO point_transactions (user_id, points_delta, transaction_type, reason, created_at)
       SELECT user_id, -point_balance, 'period_reset', $1, statement_timestamp()
         FROM user_gamifications WHERE point_balance <> 0`,
      [`Reset poin periode ${period.period_name}`]
    );
    const { rowCount: usersReset } = await client.query(
      `UPDATE user_gamifications SET point_balance = 0, discipline_level = DEFAULT
        WHERE point_balance <> 0 OR discipline_level <> 'beginner'`
    );

    await writeAudit(client, manual?.actorId ?? null, "finalize_reward_period", "reward_period", periodId, {
      period_name: period.period_name,
      mode: manual ? "manual" : "automatic",
      finalized_at: closed.finalized_at,
      award_id: award?.award_id ?? null,
      reward_id: award?.reward_id ?? null,
      reward_name: award?.reward_name ?? null,
      winner_user_id: winner?.user_id ?? null,
      winner_name: winner?.full_name ?? null,
      winner_points: winner?.period_points ?? null,
      users_reset: usersReset,
    });
    await client.query("COMMIT");
    if (award?.award_id) enqueueRewardWinnerNotification(award.award_id);
    return { ...award, finalized_at: closed.finalized_at, users_reset: usersReset };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

async function savePeriodWinner(client, periodId, winner, manual) {
  const rewardId = manual?.rewardId;
  const { rows } = rewardId
    ? await client.query("SELECT reward_id, reward_name FROM rewards WHERE reward_id = $1 FOR KEY SHARE", [rewardId])
    : await client.query(
      "SELECT reward_id, reward_name FROM rewards WHERE reward_name = $1 ORDER BY reward_id LIMIT 1 FOR KEY SHARE",
      [DEFAULT_REWARD]
    );
  let [reward] = rows;
  if (!reward) {
    if (rewardId) throw httpError(404, "Reward tidak ditemukan");
    const created = await client.query(
      `INSERT INTO rewards (reward_name, description) VALUES ($1, $2)
       RETURNING reward_id, reward_name`,
      [DEFAULT_REWARD, "Diberikan kepada peminjam dengan poin tertinggi pada periode tertentu."]
    );
    [reward] = created.rows;
  }

  const { rows: [award] } = await client.query(
    `INSERT INTO reward_awards
       (period_id, reward_id, user_id, note, is_period_winner, winner_name, winner_points, winner_level, awarded_at)
     SELECT period_id, $2, $3, $4, TRUE, $5, $6, $7, finalized_at
       FROM reward_periods WHERE period_id = $1
     ON CONFLICT (period_id, reward_id, user_id) DO UPDATE
       SET is_period_winner = TRUE, winner_name = EXCLUDED.winner_name,
           winner_points = EXCLUDED.winner_points, winner_level = EXCLUDED.winner_level,
           awarded_at = EXCLUDED.awarded_at, note = COALESCE(EXCLUDED.note, reward_awards.note)
     RETURNING award_id, period_id, reward_id, user_id, awarded_at, note, is_period_winner,
               winner_name, winner_points, winner_level`,
    [periodId, reward.reward_id, winner.user_id, manual?.note ?? null,
      winner.full_name, winner.period_points, winner.discipline_level]
  );
  return { ...award, reward_name: reward.reward_name };
}

export async function revokeAward(actorId, awardId) {
  const id = parseId(awardId, "ID penghargaan");
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const { rows: [award] } = await client.query(
      `SELECT period_id, reward_id, user_id, is_period_winner
         FROM reward_awards WHERE award_id = $1 FOR UPDATE`,
      [id]
    );
    if (!award) throw httpError(404, "Penghargaan tidak ditemukan");
    if (award.is_period_winner) throw httpError(409, "Pemenang periode yang telah ditetapkan tidak dapat dicabut");
    await client.query("DELETE FROM reward_awards WHERE award_id = $1", [id]);
    await writeAudit(client, actorId, "revoke_reward_award", "reward_award", id, award);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

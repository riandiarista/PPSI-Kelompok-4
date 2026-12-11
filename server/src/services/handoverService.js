/**
 * handoverService.js — UC-13: Pencatatan Serah Terima Peminjaman (KF-13, KF-17, KF-25)
 *
 * Tanggung jawab:
 *  - Memvalidasi pengajuan berstatus 'approved' sebelum serah terima dilakukan.
 *  - Mencatat baris baru ke tabel loan_transactions (handover_by, handover_at, due_at).
 *  - Mengubah availability_status item menjadi 'borrowed'.
 *  - Mengubah request_status pengajuan menjadi 'completed' (proses dimulai).
 *  - Mencatat audit log KF-25.
 */

import db from "../config/db.js";
import { WIB_OFFSET, dueAtFromPlannedEnd } from "../constants/loanRules.js";
import { enqueueBorrowerNotification } from "./borrowerNotificationService.js";

// Serah terima paling cepat H-1 (00:00 WIB sehari sebelum tanggal mulai)
const EARLY_HANDOVER_MS = 24 * 60 * 60 * 1000;

function formatTanggalWib(date) {
  return new Intl.DateTimeFormat("id-ID", {
    day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Jakarta",
  }).format(date);
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Lama pinjam (hari) sesuai pengajuan. */
function durationDays(plannedStartAt, plannedEndAt) {
  return Math.max(1, Math.ceil((new Date(plannedEndAt) - new Date(plannedStartAt)) / DAY_MS));
}

/**
 * Jatuh tempo untuk serah terima yang terlambat (jadwal sudah lewat):
 * durasi asli dihitung mulai hari serah terima (WIB). Hari serah terima = hari ke-1.
 * Kalau hasilnya sudah lewat (mis. pinjam 1 hari, diserahkan setelah 16.00), mundur 1 hari.
 */
export function lateHandoverDueAt(plannedStartAt, plannedEndAt, now = new Date()) {
  const todayWib = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta" }).format(now);
  const todayStart = new Date(`${todayWib}T00:00:00${WIB_OFFSET}`);
  const plannedEnd = new Date(todayStart.getTime() + durationDays(plannedStartAt, plannedEndAt) * DAY_MS);
  let dueAt = dueAtFromPlannedEnd(plannedEnd);
  if (dueAt.getTime() <= now.getTime()) dueAt = new Date(dueAt.getTime() + DAY_MS);
  return dueAt;
}

function httpError(status, message, extra = {}) {
  const err = new Error(message);
  err.status = status;
  Object.assign(err, extra);
  return err;
}

/**
 * Mengambil daftar pengajuan berstatus 'approved' yang siap diserahterimakan.
 * Menampilkan semua pengajuan yang belum punya loan_transaction (belum
 * diserahterimakan). Serah terima boleh mulai H-1 dari tanggal mulai (lihat
 * can_handover / handover_block_reason).
 *
 * @param {object} opts
 * @param {object} [opts.now] - tanggal referensi (default: now)
 */
export async function getApprovedPendingHandover({ now = new Date() } = {}) {
  const { rows } = await db.query(
    `SELECT
       r.request_id,
       r.cart_id,
       r.borrower_id,
       u.full_name   AS borrower_name,
       u.email       AS borrower_email,
       ro.role_name  AS borrower_role,
       r.item_id,
       i.item_name,
       c.category_name,
       i.availability_status,
       r.purpose,
       r.planned_start_at,
       r.planned_end_at,
       r.submitted_at,
       ad.decided_at AS approved_at,
       approver.full_name AS approved_by_name,
       -- Hitung durasi dalam hari bulat ke atas
       CEIL(EXTRACT(EPOCH FROM (r.planned_end_at - r.planned_start_at)) / 86400)::int AS duration_days,
       -- Ada peminjaman lain (disetujui, belum selesai) pada barang yang sama sebelum tanggal mulai?
       EXISTS (
         SELECT 1 FROM loan_requests o
          WHERE o.item_id = r.item_id
            AND o.request_id <> r.request_id
            AND o.request_status = 'approved'
            AND o.planned_start_at < r.planned_start_at
            AND o.planned_end_at > $1
       ) AS has_earlier_approved
     FROM loan_requests r
     JOIN users u ON u.user_id = r.borrower_id
     LEFT JOIN roles ro ON ro.role_id = u.role_id
     JOIN items i ON i.item_id = r.item_id
     JOIN item_categories c ON c.category_id = i.category_id
     LEFT JOIN approval_decisions ad ON ad.request_id = r.request_id
     LEFT JOIN users approver ON approver.user_id = ad.approver_id
     -- Belum punya loan_transaction (belum diserahterimakan)
     LEFT JOIN loan_transactions lt ON lt.request_id = r.request_id
     WHERE r.request_status = 'approved'
       AND lt.loan_id IS NULL
     ORDER BY r.planned_start_at ASC, r.request_id ASC`,
    [now]
  );

  const nowMs = now.getTime();
  return rows.map((r) => {
    const startMs = new Date(r.planned_start_at).getTime();
    // Serah terima hanya bisa sampai batas pengembalian (Hari H 16:00 WIB)
    const dueAt   = dueAtFromPlannedEnd(r.planned_end_at);
    const endMs   = dueAt.getTime();
    const earliestMs = startMs - EARLY_HANDOVER_MS;
    const isStarted = startMs <= nowMs && endMs > nowMs;
    const isEarlyWindow = earliestMs <= nowMs && startMs > nowMs;
    const canHandover = isStarted || (isEarlyWindow && !r.has_earlier_approved);

    let handoverBlockReason = null;
    if (endMs <= nowMs) {
      handoverBlockReason = "Waktu peminjaman sudah lewat";
    } else if (nowMs < earliestMs) {
      handoverBlockReason = `Serah terima paling cepat ${formatTanggalWib(new Date(earliestMs))} (H-1)`;
    } else if (isEarlyWindow && r.has_earlier_approved) {
      handoverBlockReason = "Barang masih dijadwalkan untuk peminjaman lain sebelum tanggal mulai";
    }

    return {
      ...r,
      due_at:       dueAt.toISOString(),
      late_due_at:  endMs <= nowMs ? lateHandoverDueAt(r.planned_start_at, r.planned_end_at, now).toISOString() : null,
      handover_available_from: new Date(earliestMs).toISOString(),
      is_started:   isStarted,
      is_not_started: startMs > nowMs,
      is_early_window: isEarlyWindow,
      is_expired:   endMs <= nowMs,
      can_handover: canHandover,
      handover_block_reason: handoverBlockReason,
    };
  });
}

/**
 * Mencatat serah terima barang (UC-13).
 *
 * @param {object} opts
 * @param {number} opts.requestId   - ID pengajuan peminjaman (request_id)
 * @param {number} opts.tendikId    - user_id Tendik yang melakukan serah terima
 * @param {string} [opts.handoverNote] - catatan opsional (tidak disimpan ke DB, hanya audit)
 * @param {object} [opts.now]       - timestamp referensi (default: now)
 */
export async function recordHandover({ requestId, tendikId, handoverNote = "", lateHandover = false, now = new Date() }) {
  const reqId = Number(requestId);
  if (!Number.isInteger(reqId) || reqId <= 0) {
    throw httpError(400, "ID pengajuan tidak valid");
  }

  const client = await db.connect();
  try {
    await client.query("BEGIN");

    // Gunakan urutan penguncian yang sama dengan persetujuan.
    await client.query(
      "SELECT item_id FROM items WHERE item_id = (SELECT item_id FROM loan_requests WHERE request_id = $1) FOR UPDATE",
      [reqId]
    );
    const { rows: loanRows } = await client.query(
      `SELECT
         r.request_id,
         r.cart_id,
         r.borrower_id,
         r.item_id,
         r.purpose,
         r.planned_start_at,
         r.planned_end_at,
         r.request_status,
         i.item_name,
         i.availability_status,
         i.is_active
       FROM loan_requests r
       JOIN items i ON i.item_id = r.item_id
       WHERE r.request_id = $1
         FOR UPDATE OF r`,
      [reqId]
    );

    const loan = loanRows[0];
    if (!loan) {
      throw httpError(404, "Pengajuan peminjaman tidak ditemukan");
    }

    // Validasi: hanya 'approved' yang bisa diserahterimakan
    if (loan.request_status !== "approved") {
      throw httpError(
        409,
        `Pengajuan tidak dapat diserahterimakan karena berstatus '${loan.request_status}' (harus 'approved')`
      );
    }

    if (!loan.is_active) {
      throw httpError(409, "Barang sudah tidak aktif di inventaris dan tidak dapat diserahterimakan");
    }

    if (loan.availability_status !== "available") {
      throw httpError(
        409,
        `Barang tidak dapat diserahterimakan karena status inventarisnya '${loan.availability_status}'`
      );
    }

    // Validasi: cek belum ada loan_transaction (idempoten guard)
    const { rows: existingTx } = await client.query(
      `SELECT loan_id FROM loan_transactions WHERE request_id = $1`,
      [reqId]
    );
    if (existingTx.length > 0) {
      throw httpError(409, "Serah terima untuk pengajuan ini sudah pernah dicatat");
    }

    const { rows: activeLoans } = await client.query(
      `SELECT lt.loan_id
         FROM loan_transactions lt
         JOIN loan_requests lr ON lr.request_id = lt.request_id
        WHERE lr.item_id = $1
          AND lt.transaction_status IN ('borrowed', 'overdue')
        LIMIT 1`,
      [loan.item_id]
    );
    if (activeLoans.length > 0) {
      throw httpError(409, "Barang masih memiliki transaksi peminjaman aktif yang belum dikembalikan");
    }

    // Serah terima paling cepat H-1 dari tanggal mulai
    const startMs = new Date(loan.planned_start_at).getTime();
    const earliestMs = startMs - EARLY_HANDOVER_MS;
    if (now.getTime() < earliestMs) {
      throw httpError(
        409,
        `Serah terima paling cepat dapat dilakukan mulai ${formatTanggalWib(new Date(earliestMs))} (H-1 dari tanggal mulai peminjaman).`
      );
    }

    // H-1: hanya boleh jika barang tidak dijadwalkan untuk peminjaman lain sebelum tanggal mulai
    if (now.getTime() < startMs) {
      const { rows: earlier } = await client.query(
        `SELECT request_id FROM loan_requests
          WHERE item_id = $1
            AND request_id <> $2
            AND request_status = 'approved'
            AND planned_start_at < $3
            AND planned_end_at > $4
          LIMIT 1`,
        [loan.item_id, reqId, loan.planned_start_at, now]
      );
      if (earlier.length > 0) {
        throw httpError(
          409,
          "Barang masih dijadwalkan untuk peminjaman lain sebelum tanggal mulai. Serah terima H-1 tidak dapat dilakukan; tunggu hingga tanggal mulai peminjaman."
        );
      }
    }

    // due_at = hari terakhir peminjaman (Hari H) pukul 16:00 WIB.
    // planned_end_at eksklusif (00:00 hari berikutnya), jadi tidak boleh disalin mentah.
    const originalDueAt = dueAtFromPlannedEnd(loan.planned_end_at);
    let dueAt = originalDueAt;
    const handoverAt = now;
    const isLate = originalDueAt.getTime() <= handoverAt.getTime();

    // Jadwal sudah lewat: hanya boleh bila diminta eksplisit (late_handover),
    // jatuh tempo baru = durasi asli dihitung dari hari serah terima.
    if (isLate) {
      if (!lateHandover) {
        throw httpError(
          409,
          "Batas pengembalian (Hari H pukul 16.00 WIB) sudah terlewat. Gunakan serah terima terlambat atau batalkan pengajuan."
        );
      }
      dueAt = lateHandoverDueAt(loan.planned_start_at, loan.planned_end_at, now);

      const { rows: clash } = await client.query(
        `SELECT request_id FROM loan_requests
          WHERE item_id = $1
            AND request_id <> $2
            AND request_status = 'approved'
            AND planned_start_at < $3
            AND planned_end_at > $4
          LIMIT 1`,
        [loan.item_id, reqId, dueAt, now]
      );
      if (clash.length > 0) {
        throw httpError(
          409,
          `Barang sudah dijadwalkan untuk peminjaman lain sebelum ${formatTanggalWib(dueAt)}. Serah terima terlambat tidak dapat dilakukan; batalkan pengajuan ini.`
        );
      }
    }

    // 1. Catat loan_transaction
    const { rows: txRows } = await client.query(
      `INSERT INTO loan_transactions
         (request_id, handover_by, handover_at, due_at, transaction_status)
       VALUES ($1, $2, $3, $4, 'borrowed')
       RETURNING loan_id, handover_at, due_at, transaction_status`,
      [reqId, tendikId, handoverAt, dueAt]
    );
    const transaction = txRows[0];

    // 2. Ubah availability_status item menjadi 'borrowed'
    await client.query(
      `UPDATE items SET availability_status = 'borrowed' WHERE item_id = $1`,
      [loan.item_id]
    );

    // 3. Ubah request_status menjadi 'completed' (proses peminjaman aktif)
    await client.query(
      `UPDATE loan_requests SET request_status = 'completed' WHERE request_id = $1`,
      [reqId]
    );

    // 4. Catat audit log (KF-25)
    await client.query(
      `INSERT INTO audit_logs (actor_user_id, action_type, entity_type, entity_id, details)
       VALUES ($1, 'handover_loan', 'loan_transaction', $2, $3)`,
      [
        tendikId,
        transaction.loan_id,
        JSON.stringify({
          request_id:   reqId,
          cart_id:      loan.cart_id,
          item_id:      loan.item_id,
          item_name:    loan.item_name,
          borrower_id:  loan.borrower_id,
          handover_at:  handoverAt.toISOString(),
          due_at:       dueAt.toISOString(),
          late_handover: isLate,
          original_due_at: isLate ? originalDueAt.toISOString() : undefined,
          note:         handoverNote || null,
        }),
      ]
    );

    await client.query("COMMIT");
    enqueueBorrowerNotification(reqId, "handed_over");

    return {
      loan_id:            transaction.loan_id,
      request_id:         reqId,
      cart_id:            loan.cart_id,
      item_id:            loan.item_id,
      item_name:          loan.item_name,
      borrower_id:        loan.borrower_id,
      handover_at:        transaction.handover_at,
      due_at:             transaction.due_at,
      transaction_status: transaction.transaction_status,
      late_handover:      isLate,
    };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Membatalkan pengajuan disetujui yang tidak sempat diserahterimakan sampai
 * batas pengembalian (Hari H 16:00 WIB) terlewat.
 *
 * @param {object} opts
 * @param {number} opts.requestId - ID pengajuan
 * @param {number} opts.tendikId  - user_id Tendik yang membatalkan
 * @param {string} [opts.reason]  - keterangan opsional (disimpan di audit log)
 * @param {object} [opts.now]     - timestamp referensi (default: now)
 */
export async function cancelExpiredHandover({ requestId, tendikId, reason = "", now = new Date() }) {
  const reqId = Number(requestId);
  if (!Number.isInteger(reqId) || reqId <= 0) {
    throw httpError(400, "ID pengajuan tidak valid");
  }
  const note = String(reason || "").trim();
  if (note.length > 500) {
    throw httpError(400, "Keterangan maksimal 500 karakter");
  }

  const client = await db.connect();
  try {
    await client.query("BEGIN");

    const { rows } = await client.query(
      `SELECT r.request_id, r.cart_id, r.borrower_id, r.item_id, r.request_status, r.planned_end_at, i.item_name
         FROM loan_requests r
         JOIN items i ON i.item_id = r.item_id
        WHERE r.request_id = $1
          FOR UPDATE OF r`,
      [reqId]
    );
    const loan = rows[0];
    if (!loan) {
      throw httpError(404, "Pengajuan peminjaman tidak ditemukan");
    }
    if (loan.request_status !== "approved") {
      throw httpError(409, `Pengajuan berstatus '${loan.request_status}', tidak dapat dibatalkan dari serah terima`);
    }

    const { rows: existingTx } = await client.query(
      "SELECT 1 FROM loan_transactions WHERE request_id = $1",
      [reqId]
    );
    if (existingTx.length > 0) {
      throw httpError(409, "Pengajuan ini sudah diserahterimakan");
    }

    if (dueAtFromPlannedEnd(loan.planned_end_at).getTime() > now.getTime()) {
      throw httpError(409, "Waktu peminjaman belum lewat. Pengajuan masih dapat diserahterimakan.");
    }

    await client.query(
      "UPDATE loan_requests SET request_status = 'cancelled' WHERE request_id = $1",
      [reqId]
    );

    await client.query(
      `INSERT INTO audit_logs (actor_user_id, action_type, entity_type, entity_id, details)
       VALUES ($1, 'cancel_expired_handover', 'loan_request', $2, $3)`,
      [
        tendikId,
        reqId,
        JSON.stringify({
          cart_id:     loan.cart_id,
          item_id:     loan.item_id,
          item_name:   loan.item_name,
          borrower_id: loan.borrower_id,
          reason:      note || null,
        }),
      ]
    );

    await client.query("COMMIT");
    return { request_id: reqId, cart_id: loan.cart_id, item_name: loan.item_name, request_status: "cancelled" };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

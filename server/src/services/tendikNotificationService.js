/**
 * tendikNotificationService.js — Background job & template email HTML responsif
 * untuk notifikasi ke Tenaga Kependidikan (Tendik) bahwa pengajuan peminjaman
 * telah DISETUJUI Kadep sehingga serah terima barang sudah boleh dilakukan.
 */

import db from "../config/db.js";
import { ROLES } from "../constants/roles.js";
import { getTransporter, sendEmail } from "./emailService.js";
import {
  escapeHtml,
  formatLoanDateRangeWib,
  resolveClientBaseUrl,
} from "./kadepNotificationService.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_RETRY_BASE_MS = 1500;

const CONDITION_LABELS = {
  good: "Baik",
  minor_damage: "Rusak Ringan",
  major_damage: "Rusak Berat",
};

const pendingQueue = [];
const activePromises = new Set();
let isDraining = false;
let autoNotifyInTest = false;

/**
 * Mengatur apakah background job otomatis berjalan saat running di `node --test`.
 * Default false agar test suite lain (mis. approval.test.js) tidak mengirim email
 * SMTP sungguhan atau meninggalkan query pool terbuka setelah `db.end()`.
 */
export function setAutoNotifyTendikInTest(enabled) {
  autoNotifyInTest = Boolean(enabled);
}

function isRunningInTestContext() {
  return Boolean(process.env.NODE_TEST_CONTEXT) || process.env.NODE_ENV === "test";
}

/**
 * Membangun URL langsung ke halaman Serah Terima di dashboard Tendik,
 * dengan pengajuan terkait disorot (?request_id=...).
 */
export function buildTendikHandoverUrl(requestId, clientBaseUrl = null) {
  const base = resolveClientBaseUrl(clientBaseUrl);
  return `${base}/tendik/serah-terima?request_id=${encodeURIComponent(String(requestId))}`;
}

function formatDateTimeWib(value) {
  if (!value) return "-";
  return (
    new Intl.DateTimeFormat("id-ID", {
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      timeZone: "Asia/Jakarta",
    }).format(new Date(value)) + " WIB"
  );
}

function formatDateWib(value) {
  return new Intl.DateTimeFormat("id-ID", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "Asia/Jakarta",
  }).format(new Date(value));
}

/**
 * Membangun konten email (subject, text, html) untuk notifikasi ke Tendik.
 *
 * Urutan isi:
 *   1. Status persetujuan (disetujui oleh Kadep + waktu)
 *   2. Identitas peminjam (nama, NIM, jurusan, email)
 *   3. Detail barang (nama, kategori, kondisi, keperluan)
 *   4. Jadwal peminjaman & tanggal serah terima paling cepat
 *   5. Tombol CTA "Proses Serah Terima" ke halaman serah terima dashboard Tendik
 */
export function buildLoanApprovedTendikEmail({
  requestId,
  tendikName = "Tenaga Kependidikan",
  approverName,
  approvedAt,
  borrowerName,
  borrowerNim,
  borrowerJurusan,
  borrowerEmail,
  itemName,
  categoryName,
  itemCondition = "good",
  purpose,
  plannedStartAt,
  plannedEndAt,
  durationDays,
  handoverUrl,
}) {
  const safeRequestId = Number(requestId);
  const resolvedUrl = handoverUrl || buildTendikHandoverUrl(safeRequestId);
  const dateRangeText = formatLoanDateRangeWib(plannedStartAt, plannedEndAt);
  const resolvedDuration =
    Number(durationDays) ||
    Math.max(1, Math.round((new Date(plannedEndAt).getTime() - new Date(plannedStartAt).getTime()) / DAY_MS));
  const durationText = `${resolvedDuration} hari`;
  const handoverDateText = formatDateWib(plannedStartAt);

  const displayApprover = String(approverName || "").trim() || "Ketua Departemen";
  const displayApprovedAt = formatDateTimeWib(approvedAt);
  const displayName = String(borrowerName || "-").trim() || "-";
  const displayNim = String(borrowerNim || "").trim() || "Belum diisi";
  const displayJurusan = String(borrowerJurusan || "").trim() || "Belum diisi";
  const displayEmail = String(borrowerEmail || "-").trim() || "-";
  const displayItemName = String(itemName || "-").trim() || "-";
  const displayCategory = String(categoryName || "-").trim() || "-";
  const displayCondition = CONDITION_LABELS[itemCondition] || itemCondition || "Baik";
  const displayPurpose = String(purpose || "-").trim() || "-";

  const subject = `[Enventory UNP] Peminjaman Disetujui – Siap Serah Terima: ${displayItemName} untuk ${displayName}`;

  const text = `Yth. ${tendikName},

Pengajuan peminjaman #${safeRequestId} telah DISETUJUI oleh ${displayApprover} pada ${displayApprovedAt}.
Serah terima barang kepada peminjam sudah boleh dilakukan.

1. Nama Peminjam : ${displayName}
2. NIM           : ${displayNim}
3. Jurusan       : ${displayJurusan}
4. Email         : ${displayEmail}
5. Detail Barang : ${displayItemName} (${displayCategory}, Kondisi: ${displayCondition})
   Keperluan     : ${displayPurpose}
6. Jadwal Peminjaman : ${dateRangeText} (${durationText})
   Serah terima mulai: ${handoverDateText}

Proses Serah Terima:
${resolvedUrl}

--
Email otomatis dari Enventory UNP. Mohon tidak membalas email ini.`;

  const row = (label, valueHtml, { last = false, strong = false } = {}) => `
                      <tr>
                        <td class="info-label" width="38%" valign="top" style="padding: 10px 8px 10px 0; font-size: 13px; color: #64748B;${last ? "" : " border-bottom: 1px solid #E2E8F0;"}">
                          ${label}
                        </td>
                        <td class="info-value" width="62%" valign="top" style="padding: 10px 0; font-size: 14px; font-weight: ${strong ? 700 : 600}; color: #14231F;${last ? "" : " border-bottom: 1px solid #E2E8F0;"}">
                          ${valueHtml}
                        </td>
                      </tr>`;

  const html = `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="X-UA-Compatible" content="IE=edge" />
  <title>${escapeHtml(subject)}</title>
  <style>
    @media only screen and (max-width: 620px) {
      .email-wrapper { padding: 16px 10px !important; }
      .email-card { border-radius: 12px !important; }
      .email-header { padding: 22px 20px !important; }
      .email-body { padding: 20px !important; }
      .info-label, .info-value { display: block !important; width: 100% !important; text-align: left !important; }
      .info-label { padding-bottom: 2px !important; border-bottom: 0 !important; }
      .info-value { padding-top: 0 !important; padding-bottom: 10px !important; }
      .cta-btn { display: block !important; width: 100% !important; box-sizing: border-box !important; text-align: center !important; }
    }
  </style>
</head>
<body style="margin: 0; padding: 0; background-color: #F3F6FA; font-family: 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #14231F; -webkit-font-smoothing: antialiased;">
  <span style="display: none; max-height: 0; overflow: hidden; opacity: 0; mso-hide: all;">
    Pengajuan #${escapeHtml(safeRequestId)} (${escapeHtml(displayItemName)}) untuk ${escapeHtml(displayName)} telah disetujui. Serah terima sudah boleh dilakukan.
  </span>

  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="email-wrapper" style="background-color: #F3F6FA; padding: 32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="email-card" style="max-width: 600px; width: 100%; background-color: #FFFFFF; border-radius: 16px; border: 1px solid #E2E8F0; overflow: hidden; box-shadow: 0 4px 16px rgba(30, 63, 112, 0.06);">

          <!-- Header -->
          <tr>
            <td class="email-header" style="background: linear-gradient(135deg, #1E3F70 0%, #152D52 100%); background-color: #1E3F70; padding: 26px 32px; color: #FFFFFF;">
              <div style="font-size: 11px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: #BFDBFE; margin-bottom: 6px;">
                Enventory &bull; Departemen Bahasa Inggris UNP
              </div>
              <h1 style="margin: 0; font-size: 20px; line-height: 1.35; font-weight: 700; color: #FFFFFF;">
                Peminjaman #${escapeHtml(safeRequestId)} Disetujui &ndash; Siap Serah Terima
              </h1>
            </td>
          </tr>

          <tr>
            <td class="email-body" style="padding: 28px 32px;">
              <p style="margin: 0 0 14px 0; font-size: 15px; line-height: 1.6; color: #14231F;">
                Yth. <strong>${escapeHtml(tendikName)}</strong>,
              </p>
              <p style="margin: 0 0 18px 0; font-size: 14.5px; line-height: 1.6; color: #4A5B56;">
                Pengajuan peminjaman berikut telah disetujui oleh Ketua Departemen. Serah terima barang kepada peminjam <strong>sudah boleh dilakukan</strong> sesuai jadwal peminjaman.
              </p>

              <!-- 1. Status Persetujuan -->
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-bottom: 18px; background-color: #ECFDF5; border: 1px solid #A7F3D0; border-radius: 12px;">
                <tr>
                  <td style="padding: 14px 18px;">
                    <div style="font-size: 13px; font-weight: 700; color: #14532D;">
                      &#10003; Disetujui oleh ${escapeHtml(displayApprover)}
                    </div>
                    <div style="margin-top: 3px; font-size: 12.5px; color: #166534;">
                      ${escapeHtml(displayApprovedAt)}
                    </div>
                  </td>
                </tr>
              </table>

              <!-- Detail Card -->
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color: #F8FAFC; border: 1px solid #E2E8F0; border-radius: 12px; overflow: hidden;">
                <tr>
                  <td style="padding: 18px 20px;">
                    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse: collapse;">
                      ${row("Nama Peminjam", escapeHtml(displayName), { strong: true })}
                      ${row("NIM", escapeHtml(displayNim))}
                      ${row("Jurusan", escapeHtml(displayJurusan))}
                      ${row("Email Peminjam", `<a href="mailto:${escapeHtml(displayEmail)}" style="color: #1E3F70; text-decoration: none;">${escapeHtml(displayEmail)}</a>`)}
                      ${row(
                        "Detail Barang",
                        `<div style="font-weight: 700; color: #1E3F70;">${escapeHtml(displayItemName)}</div>
                          <div style="margin-top: 3px; font-size: 12.5px; font-weight: 400; color: #4A5B56;">
                            Kategori: ${escapeHtml(displayCategory)} &bull; Kondisi: ${escapeHtml(displayCondition)}
                          </div>
                          <div style="margin-top: 6px; padding: 8px 10px; background-color: #FFFFFF; border: 1px solid #E2E8F0; border-radius: 6px; font-size: 12.5px; font-weight: 400; color: #334155; font-style: italic;">
                            Keperluan: &ldquo;${escapeHtml(displayPurpose)}&rdquo;
                          </div>`
                      )}
                      ${row(
                        "Jadwal Peminjaman",
                        `<div>${escapeHtml(dateRangeText)}</div>
                          <div style="margin-top: 4px;">
                            <span style="display: inline-block; background-color: #E0EAFF; color: #1E3F70; font-size: 12px; font-weight: 700; padding: 2px 10px; border-radius: 999px;">
                              Durasi: ${escapeHtml(durationText)}
                            </span>
                          </div>`
                      )}
                      ${row(
                        "Serah Terima Mulai",
                        `<span style="display: inline-block; background-color: #FEF3C7; color: #92400E; border: 1px solid #FDE68A; font-size: 13px; font-weight: 700; padding: 3px 11px; border-radius: 999px;">
                            ${escapeHtml(handoverDateText)}
                          </span>`,
                        { last: true }
                      )}
                    </table>
                  </td>
                </tr>
              </table>

              <p style="margin: 18px 0 0 0; font-size: 13px; line-height: 1.6; color: #4A5B56;">
                Pastikan kondisi barang dicek bersama peminjam sebelum diserahkan, lalu konfirmasi serah terima di sistem agar jatuh tempo pengembalian tercatat.
              </p>

              <!-- CTA -->
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top: 24px;">
                <tr>
                  <td align="center">
                    <a href="${escapeHtml(resolvedUrl)}"
                       target="_blank"
                       class="cta-btn"
                       style="display: inline-block; background-color: #1E3F70; color: #FFFFFF; font-size: 15px; font-weight: 700; text-decoration: none; padding: 13px 30px; border-radius: 10px; box-shadow: 0 2px 6px rgba(30, 63, 112, 0.25);">
                      Proses Serah Terima
                    </a>
                  </td>
                </tr>
              </table>

              <p style="margin: 18px 0 0 0; font-size: 12px; line-height: 1.5; color: #64748B; text-align: center;">
                Jika tombol di atas tidak berfungsi, salin dan buka tautan berikut di browser Anda:<br />
                <a href="${escapeHtml(resolvedUrl)}" style="color: #1E3F70; word-break: break-all;">${escapeHtml(resolvedUrl)}</a>
              </p>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="background-color: #F8FAFC; border-top: 1px solid #E2E8F0; padding: 16px 32px; text-align: center;">
              <p style="margin: 0; font-size: 12px; color: #71827D; line-height: 1.5;">
                Email ini dikirim otomatis oleh sistem <strong>Enventory UNP</strong>.<br />
                Mohon tidak membalas email ini.
              </p>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  return { subject, text, html, handoverUrl: resolvedUrl };
}

/**
 * Mengambil detail pengajuan yang disetujui beserta identitas peminjam,
 * detail barang, dan informasi Kadep yang menyetujui.
 */
export async function getApprovedLoanContext(requestId, client = db) {
  const { rows } = await client.query(
    `SELECT
       r.request_id,
       r.cart_id,
       r.borrower_id,
       r.item_id,
       r.purpose,
       r.planned_start_at,
       r.planned_end_at,
       r.request_status,
       u.full_name AS borrower_name,
       u.email AS borrower_email,
       u.nim AS borrower_nim,
       u.jurusan AS borrower_jurusan,
       i.item_name,
       i.item_condition,
       c.category_name,
       ad.decided_at AS approved_at,
       approver.full_name AS approver_name
     FROM loan_requests r
     JOIN users u ON u.user_id = r.borrower_id
     JOIN items i ON i.item_id = r.item_id
     JOIN item_categories c ON c.category_id = i.category_id
     LEFT JOIN approval_decisions ad
            ON ad.request_id = r.request_id AND ad.decision = 'approved'
     LEFT JOIN users approver ON approver.user_id = ad.approver_id
    WHERE r.request_id = $1
    ORDER BY ad.decided_at DESC NULLS LAST
    LIMIT 1`,
    [requestId]
  );

  const row = rows[0];
  if (!row) return null;

  const durationDays = Math.max(
    1,
    Math.round((new Date(row.planned_end_at).getTime() - new Date(row.planned_start_at).getTime()) / DAY_MS)
  );

  return { ...row, duration_days: durationDays };
}

/**
 * Daftar email Tendik yang boleh menerima notifikasi, dari env
 * TENDIK_NOTIFICATION_EMAILS (dipisah koma). Kosong/tidak diisi = semua Tendik aktif.
 */
export function getTendikEmailWhitelist() {
  return String(process.env.TENDIK_NOTIFICATION_EMAILS || "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * Mengambil seluruh akun Tendik yang aktif, sudah disetujui, tidak terhapus,
 * dan tidak sedang dibekukan. Jika TENDIK_NOTIFICATION_EMAILS diisi, hanya
 * Tendik dengan email di daftar tersebut yang dikembalikan.
 */
export async function getActiveTendikRecipients(client = db) {
  const whitelist = getTendikEmailWhitelist();
  const { rows } = await client.query(
    `SELECT u.user_id, u.full_name, u.email
       FROM users u
       JOIN roles r ON r.role_id = u.role_id
      WHERE LOWER(r.role_name) = LOWER($1)
        AND u.is_active = TRUE
        AND COALESCE(u.registration_status, 'approved') = 'approved'
        AND u.deleted_at IS NULL
        AND (u.frozen_until IS NULL OR u.frozen_until <= NOW())
        AND COALESCE(TRIM(u.email), '') <> ''
        AND (cardinality($2::text[]) = 0 OR LOWER(TRIM(u.email)) = ANY($2::text[]))
      ORDER BY u.user_id ASC`,
    [ROLES.TENDIK, whitelist]
  );
  return rows;
}

/**
 * Mengirim notifikasi email "siap serah terima" ke semua Tendik aktif.
 * Hanya dikirim jika pengajuan masih berstatus 'approved'.
 */
export async function sendLoanApprovedNotificationToTendikNow({
  requestId,
  mailer = null,
  clientUrl = null,
  client = db,
  skipUserIds = null,
} = {}) {
  const empty = { requestId, total: 0, sent: 0, failed: 0, skipped: 0, sentUserIds: [], results: [] };

  const context = await getApprovedLoanContext(requestId, client);
  if (!context) return { ...empty, reason: "request_not_found" };
  if (context.request_status !== "approved") return { ...empty, reason: "request_not_approved" };

  const allRecipients = await getActiveTendikRecipients(client);
  const recipients = skipUserIds
    ? allRecipients.filter((t) => !skipUserIds.has(t.user_id))
    : allRecipients;

  if (recipients.length === 0) return { ...empty, reason: "no_active_tendik" };

  const handoverUrl = buildTendikHandoverUrl(context.request_id, clientUrl);
  const effectiveMailer = mailer || getTransporter();
  let sent = 0;
  let failed = 0;
  let skipped = 0;
  const sentUserIds = [];

  const settled = await Promise.allSettled(
    recipients.map(async (tendik) => {
      const emailContent = buildLoanApprovedTendikEmail({
        requestId: context.request_id,
        tendikName: tendik.full_name || "Tenaga Kependidikan",
        approverName: context.approver_name,
        approvedAt: context.approved_at,
        borrowerName: context.borrower_name,
        borrowerNim: context.borrower_nim,
        borrowerJurusan: context.borrower_jurusan,
        borrowerEmail: context.borrower_email,
        itemName: context.item_name,
        categoryName: context.category_name,
        itemCondition: context.item_condition,
        purpose: context.purpose,
        plannedStartAt: context.planned_start_at,
        plannedEndAt: context.planned_end_at,
        durationDays: context.duration_days,
        handoverUrl,
      });

      return sendEmail(
        {
          to: tendik.email,
          subject: emailContent.subject,
          text: emailContent.text,
          html: emailContent.html,
        },
        effectiveMailer
      );
    })
  );

  const results = settled.map((outcome, index) => {
    const tendik = recipients[index];
    if (outcome.status === "fulfilled") {
      if (outcome.value?.skipped) {
        skipped++;
        return { tendik_id: tendik.user_id, email: tendik.email, status: "skipped" };
      }
      sent++;
      sentUserIds.push(tendik.user_id);
      return {
        tendik_id: tendik.user_id,
        email: tendik.email,
        status: "sent",
        messageId: outcome.value?.messageId,
      };
    }

    failed++;
    const errorMessage = outcome.reason?.message || String(outcome.reason);
    console.error(
      `Gagal mengirim email notifikasi serah terima #${context.request_id} ke Tendik (${tendik.email}):`,
      errorMessage
    );
    return { tendik_id: tendik.user_id, email: tendik.email, status: "failed", error: errorMessage };
  });

  if (sent > 0 || failed > 0) {
    await client
      .query(
        `INSERT INTO audit_logs (actor_user_id, action_type, entity_type, entity_id, details)
         VALUES (NULL, 'notify_tendik_loan_approved', 'loan_request', $1, $2)`,
        [
          context.request_id,
          JSON.stringify({
            request_id: context.request_id,
            item_name: context.item_name,
            borrower_id: context.borrower_id,
            borrower_name: context.borrower_name,
            approver_name: context.approver_name,
            total_recipients: recipients.length,
            sent,
            failed,
            skipped,
            recipients: results.map((r) => ({ email: r.email, status: r.status })),
          }),
        ]
      )
      .catch((auditErr) => {
        console.error("Gagal mencatat audit log notifikasi Tendik:", auditErr.message);
      });
  }

  return {
    requestId: context.request_id,
    total: recipients.length,
    sent,
    failed,
    skipped,
    sentUserIds,
    results,
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function processSingleJob(job) {
  let attempt = 0;
  let lastResult = null;
  const alreadySentUserIds = new Set();

  while (attempt < job.maxAttempts) {
    attempt++;
    try {
      const result = await sendLoanApprovedNotificationToTendikNow({
        requestId: job.requestId,
        mailer: job.mailer,
        clientUrl: job.clientUrl,
        skipUserIds: alreadySentUserIds,
      });
      lastResult = result;

      for (const uid of result.sentUserIds || []) {
        alreadySentUserIds.add(uid);
      }

      // Retry hanya untuk penerima yang gagal bila masih ada jatah percobaan
      if (result.failed > 0 && attempt < job.maxAttempts) {
        await sleep(job.retryDelayMs * attempt);
        continue;
      }

      return result;
    } catch (err) {
      lastResult = { requestId: job.requestId, total: 0, sent: 0, failed: 1, error: err.message };
      console.error(
        `[BackgroundJob] Error memproses notifikasi Tendik #${job.requestId} (percobaan ${attempt}/${job.maxAttempts}):`,
        err.message
      );
      if (attempt < job.maxAttempts) {
        await sleep(job.retryDelayMs * attempt);
      }
    }
  }

  return lastResult;
}

function drainQueue() {
  if (isDraining || pendingQueue.length === 0) return;
  isDraining = true;

  const jobPromise = (async () => {
    try {
      while (pendingQueue.length > 0) {
        const job = pendingQueue.shift();
        await processSingleJob(job);
      }
    } finally {
      isDraining = false;
      activePromises.delete(jobPromise);
      if (pendingQueue.length > 0) {
        setImmediate(drainQueue);
      }
    }
  })();

  activePromises.add(jobPromise);
}

/**
 * Menjadwalkan pengiriman notifikasi email "siap serah terima" ke Tendik secara
 * asynchronous (background job non-blocking). Endpoint persetujuan Kadep langsung
 * mendapat respons tanpa menunggu koneksi SMTP selesai.
 */
export function enqueueLoanApprovedNotification(requestId, options = {}) {
  const reqId = Number(requestId);
  if (!Number.isInteger(reqId) || reqId <= 0) {
    return { queued: false, reason: "invalid_request_id" };
  }

  const inTest = isRunningInTestContext();
  if (inTest && !autoNotifyInTest && !options.mailer && !options.force) {
    return { queued: false, reason: "skipped_in_test_context" };
  }

  pendingQueue.push({
    requestId: reqId,
    mailer: options.mailer || null,
    clientUrl: options.clientUrl || null,
    maxAttempts: options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
    retryDelayMs: options.retryDelayMs ?? DEFAULT_RETRY_BASE_MS,
  });
  setImmediate(drainQueue);

  return { queued: true, requestId: reqId };
}

/**
 * Menunggu seluruh antrean background job notifikasi Tendik selesai diproses
 * (berguna untuk pengujian terintegrasi yang deterministik).
 */
export async function waitForTendikNotificationQueue() {
  await new Promise((resolve) => setImmediate(resolve));
  while (activePromises.size > 0 || pendingQueue.length > 0) {
    await Promise.all([...activePromises]);
    await new Promise((resolve) => setImmediate(resolve));
  }
}

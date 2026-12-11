/**
 * borrowerNotificationService.js — Background job & template email HTML responsif
 * untuk memberi tahu peminjam tentang perubahan status setiap barang.
 */

import db from "../config/db.js";
import { DEFAULT_POINT_RULES } from "../constants/pointRules.js";
import { getTransporter, sendEmail } from "./emailService.js";
import {
  escapeHtml,
  formatLoanDateRangeWib,
  resolveClientBaseUrl,
} from "./kadepNotificationService.js";
import { getApprovedLoanContext } from "./tendikNotificationService.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_RETRY_BASE_MS = 1500;

const pendingQueue = [];
const activePromises = new Set();
let isDraining = false;
let autoNotifyInTest = false;

/**
 * Mengatur apakah background job otomatis berjalan saat running di `node --test`.
 * Default false agar test suite lain tidak mengirim email SMTP sungguhan.
 */
export function setAutoNotifyBorrowerInTest(enabled) {
  autoNotifyInTest = Boolean(enabled);
}

function isRunningInTestContext() {
  return Boolean(process.env.NODE_TEST_CONTEXT) || process.env.NODE_ENV === "test";
}

/**
 * URL ke halaman "Status & notifikasi" peminjam dengan detail pengajuan terbuka.
 */
export function buildBorrowerStatusUrl(requestId, clientBaseUrl = null) {
  const base = resolveClientBaseUrl(clientBaseUrl);
  return `${base}/peminjam/status?request_id=${encodeURIComponent(String(requestId))}`;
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

function formatLongDateWib(value) {
  return new Intl.DateTimeFormat("id-ID", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "Asia/Jakarta",
  }).format(new Date(value));
}

/**
 * Membangun konten email (subject, text, html) untuk peminjam.
 *
 * Urutan isi:
 *   1. Status persetujuan (disetujui oleh Kadep + waktu)
 *   2. Detail barang & keperluan
 *   3. Jadwal peminjaman, tanggal pengambilan, batas pengembalian
 *   4. Langkah selanjutnya (serah terima di Tendik)
 *   5. CTA "Lihat Status Peminjaman"
 */
export function buildLoanApprovedBorrowerEmail({
  requestId,
  borrowerName,
  approverName,
  approvedAt,
  itemName,
  categoryName,
  purpose,
  plannedStartAt,
  plannedEndAt,
  durationDays,
  statusUrl,
}) {
  const safeRequestId = Number(requestId);
  const resolvedUrl = statusUrl || buildBorrowerStatusUrl(safeRequestId);
  const dateRangeText = formatLoanDateRangeWib(plannedStartAt, plannedEndAt);
  const resolvedDuration =
    Number(durationDays) ||
    Math.max(1, Math.round((new Date(plannedEndAt).getTime() - new Date(plannedStartAt).getTime()) / DAY_MS));
  const durationText = `${resolvedDuration} hari`;
  const pickupDateText = formatLongDateWib(plannedStartAt);
  // planned_end_at eksklusif: hari terakhir peminjaman = end - 1ms
  const returnDateText = formatLongDateWib(new Date(new Date(plannedEndAt).getTime() - 1));

  const displayName = String(borrowerName || "").trim() || "Peminjam";
  const displayApprover = String(approverName || "").trim() || "Ketua Departemen";
  const displayApprovedAt = formatDateTimeWib(approvedAt);
  const displayItemName = String(itemName || "-").trim() || "-";
  const displayCategory = String(categoryName || "-").trim() || "-";
  const displayPurpose = String(purpose || "-").trim() || "-";

  const subject = `[Enventory UNP] Pengajuan Peminjaman Disetujui: ${displayItemName}`;

  const steps = [
    `Datang ke ruang Tenaga Kependidikan (Tendik) Departemen Bahasa Inggris mulai <strong>${escapeHtml(pickupDateText)}</strong> untuk mengambil barang.`,
    "Bawa kartu identitas (KTM/kartu pegawai) untuk proses serah terima.",
    "Periksa kondisi barang bersama petugas Tendik sebelum dibawa.",
    `Kembalikan barang paling lambat <strong>${escapeHtml(returnDateText)}</strong> agar poin kedisiplinan Anda tetap terjaga.`,
  ];

  const text = `Yth. ${displayName},

Pengajuan peminjaman Anda (#${safeRequestId}) telah DISETUJUI oleh ${displayApprover} pada ${displayApprovedAt}.

Barang           : ${displayItemName} (${displayCategory})
Keperluan        : ${displayPurpose}
Jadwal Peminjaman: ${dateRangeText} (${durationText})
Ambil barang mulai     : ${pickupDateText}
Batas pengembalian     : ${returnDateText}

Langkah selanjutnya:
1. Datang ke ruang Tendik Departemen Bahasa Inggris mulai ${pickupDateText} untuk mengambil barang.
2. Bawa kartu identitas (KTM/kartu pegawai) untuk proses serah terima.
3. Periksa kondisi barang bersama petugas Tendik sebelum dibawa.
4. Kembalikan barang paling lambat ${returnDateText} agar poin kedisiplinan Anda tetap terjaga.

Lihat Status Peminjaman:
${resolvedUrl}

--
Email otomatis dari Enventory UNP. Mohon tidak membalas email ini.`;

  const row = (label, valueHtml, { last = false } = {}) => `
                      <tr>
                        <td class="info-label" width="38%" valign="top" style="padding: 10px 8px 10px 0; font-size: 13px; color: #64748B;${last ? "" : " border-bottom: 1px solid #E2E8F0;"}">
                          ${label}
                        </td>
                        <td class="info-value" width="62%" valign="top" style="padding: 10px 0; font-size: 14px; font-weight: 600; color: #14231F;${last ? "" : " border-bottom: 1px solid #E2E8F0;"}">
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
    Pengajuan #${escapeHtml(safeRequestId)} (${escapeHtml(displayItemName)}) disetujui. Ambil barang mulai ${escapeHtml(pickupDateText)}.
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
                Pengajuan Peminjaman #${escapeHtml(safeRequestId)} Disetujui
              </h1>
            </td>
          </tr>

          <tr>
            <td class="email-body" style="padding: 28px 32px;">
              <p style="margin: 0 0 14px 0; font-size: 15px; line-height: 1.6; color: #14231F;">
                Yth. <strong>${escapeHtml(displayName)}</strong>,
              </p>
              <p style="margin: 0 0 18px 0; font-size: 14.5px; line-height: 1.6; color: #4A5B56;">
                Kabar baik! Pengajuan peminjaman barang Anda telah <strong>disetujui</strong>. Silakan ambil barang di Tendik sesuai jadwal di bawah ini.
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

              <!-- 2 & 3. Detail Barang dan Jadwal -->
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color: #F8FAFC; border: 1px solid #E2E8F0; border-radius: 12px; overflow: hidden;">
                <tr>
                  <td style="padding: 18px 20px;">
                    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse: collapse;">
                      ${row(
                        "Barang",
                        `<div style="font-weight: 700; color: #1E3F70;">${escapeHtml(displayItemName)}</div>
                          <div style="margin-top: 3px; font-size: 12.5px; font-weight: 400; color: #4A5B56;">Kategori: ${escapeHtml(displayCategory)}</div>`
                      )}
                      ${row(
                        "Keperluan",
                        `<span style="font-weight: 400; font-style: italic; color: #334155;">&ldquo;${escapeHtml(displayPurpose)}&rdquo;</span>`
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
                        "Ambil Barang Mulai",
                        `<span style="display: inline-block; background-color: #ECFDF5; color: #14532D; border: 1px solid #A7F3D0; font-size: 13px; font-weight: 700; padding: 3px 11px; border-radius: 999px;">
                            ${escapeHtml(pickupDateText)}
                          </span>`
                      )}
                      ${row(
                        "Batas Pengembalian",
                        `<span style="display: inline-block; background-color: #FEF3C7; color: #92400E; border: 1px solid #FDE68A; font-size: 13px; font-weight: 700; padding: 3px 11px; border-radius: 999px;">
                            ${escapeHtml(returnDateText)}
                          </span>`,
                        { last: true }
                      )}
                    </table>
                  </td>
                </tr>
              </table>

              <!-- 4. Langkah Selanjutnya -->
              <h2 style="margin: 24px 0 10px 0; font-size: 15px; font-weight: 700; color: #14231F;">Langkah selanjutnya</h2>
              <ol style="margin: 0; padding-left: 20px; font-size: 13.5px; line-height: 1.65; color: #4A5B56;">
                ${steps.map((s) => `<li style="margin-bottom: 6px;">${s}</li>`).join("\n                ")}
              </ol>

              <!-- 5. CTA -->
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top: 24px;">
                <tr>
                  <td align="center">
                    <a href="${escapeHtml(resolvedUrl)}"
                       target="_blank"
                       class="cta-btn"
                       style="display: inline-block; background-color: #1E3F70; color: #FFFFFF; font-size: 15px; font-weight: 700; text-decoration: none; padding: 13px 30px; border-radius: 10px; box-shadow: 0 2px 6px rgba(30, 63, 112, 0.25);">
                      Lihat Status Peminjaman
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

  return { subject, text, html, statusUrl: resolvedUrl };
}

/**
 * Mengirim email "pengajuan disetujui" ke peminjam pemilik pengajuan.
 */
export function sendLoanApprovedNotificationToBorrowerNow(options) {
  return sendBorrowerNotificationNow(options);
}

const LIFECYCLE_SUBJECTS = {
  rejected: "Pengajuan peminjaman ditolak",
  handed_over: "Barang telah diserahterimakan",
  returned: "Pengembalian barang dikonfirmasi",
};

const RETURN_CONDITIONS = {
  good: "baik",
  minor_damage: "rusak ringan",
  major_damage: "rusak berat",
};

function buildLifecycleEmail(event, context, clientUrl) {
  const subject = `${LIFECYCLE_SUBJECTS[event]} – ${context.item_name}`;
  const lines = [
    `Halo ${context.borrower_name},`,
    "",
    `${LIFECYCLE_SUBJECTS[event]} untuk ${context.item_name}.`,
    `Pengajuan barang #${context.request_id}${context.cart_id ? ` · Keranjang #${context.cart_id}` : ""}`,
    `Jadwal peminjaman: ${formatLoanDateRangeWib(context.planned_start_at, context.planned_end_at)}`,
  ];
  if (event === "rejected") {
    lines.push(`Alasan penolakan: ${context.reason}`);
  } else if (event === "handed_over") {
    lines.push(`Diserahkan pada: ${formatDateTimeWib(context.handover_at)}`);
    lines.push(`Batas pengembalian: ${formatDateTimeWib(context.due_at)}`);
  } else {
    lines.push(`Dikembalikan pada: ${formatDateTimeWib(context.returned_at)}`);
    lines.push(`Kondisi barang: ${RETURN_CONDITIONS[context.return_condition]}`);
    lines.push(`Keterlambatan: ${context.late_days} hari`);
    lines.push(`Perubahan poin: ${context.point_delta > 0 ? "+" : ""}${context.point_delta}`);
  }
  const statusUrl = buildBorrowerStatusUrl(context.request_id, clientUrl);
  lines.push("", `Lihat status: ${statusUrl}`);
  return { subject, text: lines.join("\n"), html: buildLifecycleEmailHtml(event, context, statusUrl) };
}

const LIFECYCLE_HTML = {
  rejected: {
    title: "Pengajuan Peminjaman Ditolak",
    intro: (item) => `Pengajuan peminjaman barang <strong>${item}</strong> Anda <strong>ditolak</strong>.`,
  },
  handed_over: {
    title: "Barang Telah Diserahterimakan",
    intro: (item) =>
      `Barang <strong>${item}</strong> telah <strong>diserahterimakan</strong> kepada Anda. Harap kembalikan barang paling lambat pada:`,
  },
  returned: {
    title: "Pengembalian Barang Dikonfirmasi",
    intro: (item) => `Pengembalian barang <strong>${item}</strong> telah <strong>dikonfirmasi</strong> oleh Tendik.`,
  },
};

function buildLifecycleEmailHtml(event, context, statusUrl) {
  const cfg = LIFECYCLE_HTML[event];
  const name = escapeHtml(context.borrower_name);
  const item = escapeHtml(context.item_name);
  const highlight = (value) =>
    `<div style="background-color: #F8FAF9; border-left: 4px solid #1E3F70; padding: 12px 16px; margin: 16px 0; font-size: 15px;">
    <strong>${escapeHtml(value)}</strong>
  </div>`;
  const row = (label, value) =>
    `<tr><td style="padding: 6px 12px 6px 0; color: #64748B; font-size: 13.5px; vertical-align: top; white-space: nowrap;">${label}</td><td style="padding: 6px 0; font-size: 14px;">${escapeHtml(value)}</td></tr>`;

  const rows = [
    row("Pengajuan", `#${context.request_id}${context.cart_id ? ` · Keranjang #${context.cart_id}` : ""}`),
    row("Jadwal peminjaman", formatLoanDateRangeWib(context.planned_start_at, context.planned_end_at)),
  ];
  let middle = "";
  let note = "";
  if (event === "rejected") {
    rows.push(row("Alasan penolakan", context.reason));
  } else if (event === "handed_over") {
    middle = highlight(formatDateTimeWib(context.due_at));
    rows.push(row("Diserahkan pada", formatDateTimeWib(context.handover_at)));
    rows.push(row("Batas pengembalian", formatDateTimeWib(context.due_at)));
    note = `<p>Harap pastikan barang dikembalikan ke Tenaga Kependidikan (Tendik) tepat waktu sebelum batas waktu tersebut.</p>
  <div style="background-color: #FEF6E6; border: 1px solid #FFE8B8; border-radius: 6px; padding: 12px; margin: 16px 0; color: #855302; font-size: 13.5px;">
    ⚠️ <strong>Perhatian:</strong> Keterlambatan pengembalian akan dikenakan pengurangan poin disiplin sebesar <strong>${Math.abs(DEFAULT_POINT_RULES.LATE_PER_DAY)} poin per hari</strong>.
  </div>`;
  } else {
    const delta = Number(context.point_delta) || 0;
    rows.push(row("Dikembalikan pada", formatDateTimeWib(context.returned_at)));
    rows.push(row("Kondisi barang", RETURN_CONDITIONS[context.return_condition] || "-"));
    rows.push(row("Keterlambatan", `${context.late_days ?? 0} hari`));
    rows.push(row("Perubahan poin", `${delta > 0 ? "+" : ""}${delta}`));
  }

  return `<div style="font-family: Arial, sans-serif; line-height: 1.6; color: #14231F; max-width: 600px; margin: 0 auto; border: 1px solid #E5E7EB; border-radius: 8px; padding: 24px; background-color: #ffffff;">
  <div style="border-bottom: 2px solid #1E3F70; padding-bottom: 12px; margin-bottom: 20px;">
    <h2 style="color: #1E3F70; margin: 0; font-size: 20px;">${cfg.title}</h2>
  </div>
  <p>Halo <strong>${name}</strong>,</p>
  <p>${cfg.intro(item)}</p>
  ${middle}
  <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin: 16px 0; border-collapse: collapse;">
    ${rows.join("\n    ")}
  </table>
  ${note}
  <p style="margin: 20px 0;">
    <a href="${escapeHtml(statusUrl)}" target="_blank" style="display: inline-block; background-color: #1E3F70; color: #ffffff; text-decoration: none; font-weight: bold; padding: 10px 20px; border-radius: 6px;">Lihat Status Peminjaman</a>
  </p>
  <p>Terima kasih atas kerja samanya dalam menjaga inventaris departemen.</p>
  <hr style="border: none; border-top: 1px solid #E5E7EB; margin: 24px 0 16px 0;" />
  <p style="font-size: 12px; color: #71827D; margin: 0; text-align: center;">Email otomatis dari Enventory, jangan dibalas</p>
</div>`;
}

async function getLifecycleContext(requestId, client) {
  const { rows } = await client.query(
    `SELECT r.request_id, r.cart_id, r.borrower_id, r.planned_start_at, r.planned_end_at,
            u.full_name AS borrower_name, u.email AS borrower_email, i.item_name,
            ad.reason, lt.handover_at, lt.due_at, ri.returned_at, ri.return_condition, ri.late_days,
            COALESCE((SELECT SUM(pt.points_delta)::int FROM point_transactions pt WHERE pt.loan_id = lt.loan_id
                         AND pt.transaction_type IN ('on_time_return', 'late_penalty')), 0) AS point_delta
       FROM loan_requests r
       JOIN users u ON u.user_id = r.borrower_id
       JOIN items i ON i.item_id = r.item_id
       LEFT JOIN approval_decisions ad ON ad.request_id = r.request_id AND ad.decision = 'rejected'
       LEFT JOIN loan_transactions lt ON lt.request_id = r.request_id
       LEFT JOIN return_inspections ri ON ri.loan_id = lt.loan_id
      WHERE r.request_id = $1`,
    [requestId]
  );
  return rows[0];
}

async function sendBorrowerNotificationNow({
  requestId,
  event = "approved",
  mailer = null,
  clientUrl = null,
  client = db,
} = {}) {
  const base = { requestId, sent: 0, failed: 0, skipped: 0 };

  const context = event === "approved"
    ? await getApprovedLoanContext(requestId, client)
    : await getLifecycleContext(requestId, client);
  if (!context) return { ...base, reason: "request_not_found" };
  if (event === "approved" && !context.approved_at && context.request_status !== "approved") {
    return { ...base, reason: "request_not_approved" };
  }
  const eventRecorded = { rejected: context.reason, handed_over: context.handover_at, returned: context.returned_at };
  if (event !== "approved" && !eventRecorded[event]) return { ...base, reason: "event_not_found" };

  const to = String(context.borrower_email || "").trim();
  if (!to) return { ...base, reason: "borrower_email_missing" };

  const emailContent = event === "approved" ? buildLoanApprovedBorrowerEmail({
    requestId: context.request_id,
    borrowerName: context.borrower_name,
    approverName: context.approver_name,
    approvedAt: context.approved_at,
    itemName: context.item_name,
    categoryName: context.category_name,
    purpose: context.purpose,
    plannedStartAt: context.planned_start_at,
    plannedEndAt: context.planned_end_at,
    durationDays: context.duration_days,
    statusUrl: buildBorrowerStatusUrl(context.request_id, clientUrl),
  }) : buildLifecycleEmail(event, context, clientUrl);

  let result;
  try {
    const sendResult = await sendEmail(
      { to, subject: emailContent.subject, text: emailContent.text, html: emailContent.html },
      mailer || getTransporter()
    );
    result = sendResult?.skipped
      ? { ...base, skipped: 1, email: to, status: "skipped" }
      : { ...base, sent: 1, email: to, status: "sent", messageId: sendResult?.messageId };
  } catch (err) {
    console.error(
      `Gagal mengirim email ${event} untuk pengajuan #${context.request_id} ke peminjam (${to}):`,
      err.message
    );
    result = { ...base, failed: 1, email: to, status: "failed", error: err.message };
  }

  if (result.sent || result.failed) {
    await client
      .query(
        `INSERT INTO audit_logs (actor_user_id, action_type, entity_type, entity_id, details)
         VALUES (NULL, $1, 'loan_request', $2, $3)`,
        [
          `notify_borrower_loan_${event}`,
          context.request_id,
          JSON.stringify({
            request_id: context.request_id,
            cart_id: context.cart_id,
            item_name: context.item_name,
            borrower_id: context.borrower_id,
            email: to,
            status: result.status,
            error: result.error,
          }),
        ]
      )
      .catch((auditErr) => {
        console.error("Gagal mencatat audit log notifikasi peminjam:", auditErr.message);
      });
  }

  return result;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function processSingleJob(job) {
  let lastResult = null;
  for (let attempt = 1; attempt <= job.maxAttempts; attempt++) {
    try {
      lastResult = await sendBorrowerNotificationNow({
        requestId: job.requestId,
        event: job.event,
        mailer: job.mailer,
        clientUrl: job.clientUrl,
      });
      if (!lastResult.failed) return lastResult;
    } catch (err) {
      lastResult = { requestId: job.requestId, sent: 0, failed: 1, error: err.message };
      console.error(
        `[BackgroundJob] Error memproses notifikasi peminjam #${job.requestId} (percobaan ${attempt}/${job.maxAttempts}):`,
        err.message
      );
    }
    if (attempt < job.maxAttempts) await sleep(job.retryDelayMs * attempt);
  }
  return lastResult;
}

function drainQueue() {
  if (isDraining || pendingQueue.length === 0) return;
  isDraining = true;

  const jobPromise = (async () => {
    try {
      while (pendingQueue.length > 0) {
        await processSingleJob(pendingQueue.shift());
      }
    } finally {
      isDraining = false;
      activePromises.delete(jobPromise);
      if (pendingQueue.length > 0) setImmediate(drainQueue);
    }
  })();

  activePromises.add(jobPromise);
}

/**
 * Menjadwalkan email "pengajuan disetujui" ke peminjam secara asynchronous
 * (background job non-blocking) setelah Kadep menyetujui pengajuan.
 */
export function enqueueBorrowerApprovedNotification(requestId, options = {}) {
  return enqueueBorrowerNotification(requestId, "approved", options);
}

export function enqueueBorrowerNotification(requestId, event, options = {}) {
  const reqId = Number(requestId);
  if (!Number.isInteger(reqId) || reqId <= 0) {
    return { queued: false, reason: "invalid_request_id" };
  }

  if (isRunningInTestContext() && !autoNotifyInTest && !options.mailer && !options.force) {
    return { queued: false, reason: "skipped_in_test_context" };
  }

  pendingQueue.push({
    requestId: reqId,
    event,
    mailer: options.mailer || null,
    clientUrl: options.clientUrl || null,
    maxAttempts: options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
    retryDelayMs: options.retryDelayMs ?? DEFAULT_RETRY_BASE_MS,
  });
  setImmediate(drainQueue);

  return { queued: true, requestId: reqId };
}

/**
 * Menunggu antrean background job notifikasi peminjam selesai (untuk pengujian).
 */
export async function waitForBorrowerNotificationQueue() {
  await new Promise((resolve) => setImmediate(resolve));
  while (activePromises.size > 0 || pendingQueue.length > 0) {
    await Promise.all([...activePromises]);
    await new Promise((resolve) => setImmediate(resolve));
  }
}

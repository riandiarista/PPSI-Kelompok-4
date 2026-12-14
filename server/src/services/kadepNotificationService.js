/**
 * kadepNotificationService.js — Background job & template email HTML responsif
 * untuk notifikasi pengajuan peminjaman barang baru ke Ketua Departemen (Kadep).
 */

import db from "../config/db.js";
import { ROLES } from "../constants/roles.js";
import { getTransporter, sendEmail } from "./emailService.js";
import { getLevelMeta } from "./pointsService.js";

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
 * Default false agar test suite lain tidak mengirim email SMTP sungguhan atau
 * meninggalkan query pool terbuka setelah `db.end()`.
 */
export function setAutoNotifyInTest(enabled) {
  autoNotifyInTest = Boolean(enabled);
}

function isRunningInTestContext() {
  return Boolean(process.env.NODE_TEST_CONTEXT) || process.env.NODE_ENV === "test";
}

export function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Alamat frontend yang sudah di-deploy (Vercel) dan alamat dev lokal (Vite).
export const PRODUCTION_CLIENT_URL = "https://ppsi-kelompok-4.vercel.app";
const DEV_CLIENT_URL = "http://localhost:5173";

const isLocalUrl = (url) => /\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(url);

// Alamat frontend untuk tombol/tautan di semua email. Urutan: override -> env CLIENT_URL
// (alamat pertama bila dipisah koma) -> bawaan. Di production, alamat localhost tidak
// pernah dipakai karena tidak bisa dibuka penerima email.
export function resolveClientBaseUrl(overrideUrl = null) {
  const isProd = process.env.NODE_ENV === "production";
  const fromEnv = String(process.env.CLIENT_URL || "").split(",")[0];
  const candidate = String(overrideUrl || fromEnv).trim().replace(/\/+$/, "");

  if (candidate && !(isProd && isLocalUrl(candidate))) return candidate;
  return isProd ? PRODUCTION_CLIENT_URL : DEV_CLIENT_URL;
}

/** Peringatan saat start bila CLIENT_URL di production kosong / masih localhost. */
export function warnIfClientUrlMisconfigured() {
  if (process.env.NODE_ENV !== "production") return;
  const fromEnv = String(process.env.CLIENT_URL || "").split(",")[0].trim();
  if (!fromEnv || isLocalUrl(fromEnv)) {
    console.warn(
      `[PERINGATAN] CLIENT_URL kosong / masih localhost; link email memakai ${PRODUCTION_CLIENT_URL}.`
    );
  }
}

/**
 * Membangun URL langsung ke halaman detail approval pengajuan di dashboard Kadep.
 */
export function buildKadepApprovalDetailUrl(requestId, clientBaseUrl = null) {
  const base = resolveClientBaseUrl(clientBaseUrl);
  return `${base}/kadep/antrean?request_id=${encodeURIComponent(String(requestId))}`;
}

/**
 * Format rentang tanggal peminjaman dalam bahasa Indonesia (WIB).
 * planned_end_at bersifat eksklusif ([start, end)), sehingga tanggal akhir
 * yang ditampilkan adalah `end - 1ms` dalam zona waktu Asia/Jakarta.
 */
export function formatLoanDateRangeWib(startAt, endAt) {
  const fmt = new Intl.DateTimeFormat("id-ID", {
    weekday: "long",
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "Asia/Jakarta",
  });

  const start = new Date(startAt);
  const inclusiveEnd = new Date(new Date(endAt).getTime() - 1);

  const startStr = fmt.format(start);
  const endStr = fmt.format(inclusiveEnd);

  return startStr === endStr ? startStr : `${startStr} – ${endStr}`;
}

/**
 * Membangun konten email (subject, text, html) untuk notifikasi ke Kadep.
 *
 * Urutan isi sesuai kebutuhan keterbacaan dan estetika:
 *   1. Nama peminjam
 *   2. NIM
 *   3. Jurusan
 *   4. Detail barang (nama barang, kategori, kondisi, keperluan)
 *   5. Tanggal dan durasi peminjaman
 *   6. Poin (saldo poin + level kedisiplinan)
 *   7. Tombol CTA "Tinjau Pengajuan" ke halaman detail approval dashboard Kadep
 */
export function buildNewLoanKadepEmail({
  requestId,
  kadepName = "Ketua Departemen",
  borrowerName,
  borrowerNim,
  borrowerJurusan,
  itemName,
  categoryName,
  itemCondition = "good",
  purpose,
  plannedStartAt,
  plannedEndAt,
  durationDays,
  pointBalance = 0,
  reviewUrl,
}) {
  const safeRequestId = Number(requestId);
  const resolvedReviewUrl = reviewUrl || buildKadepApprovalDetailUrl(safeRequestId);
  const dateRangeText = formatLoanDateRangeWib(plannedStartAt, plannedEndAt);
  const resolvedDuration =
    Number(durationDays) ||
    Math.max(1, Math.round((new Date(plannedEndAt).getTime() - new Date(plannedStartAt).getTime()) / DAY_MS));
  const durationText = `${resolvedDuration} hari`;

  const displayName = String(borrowerName || "-").trim() || "-";
  const displayNim = String(borrowerNim || "").trim() || "Belum diisi";
  const displayJurusan = String(borrowerJurusan || "").trim() || "Belum diisi";
  const displayItemName = String(itemName || "-").trim() || "-";
  const displayCategory = String(categoryName || "-").trim() || "-";
  const displayCondition = CONDITION_LABELS[itemCondition] || itemCondition || "Baik";
  const displayPurpose = String(purpose || "-").trim() || "-";

  const numericPoints = Number.isFinite(Number(pointBalance)) ? Number(pointBalance) : 0;
  const levelMeta = getLevelMeta(numericPoints);
  const pointsText = `${numericPoints} Poin (${levelMeta.label})`;

  const subject = `[Enventory UNP] Pengajuan Peminjaman Baru: ${displayItemName} oleh ${displayName}`;

  const text = `Yth. ${kadepName},

Terdapat pengajuan peminjaman barang baru (#${safeRequestId}) yang menunggu tinjauan Anda:

1. Nama Peminjam : ${displayName}
2. NIM           : ${displayNim}
3. Jurusan       : ${displayJurusan}
4. Detail Barang : ${displayItemName} (${displayCategory}, Kondisi: ${displayCondition})
   Keperluan     : ${displayPurpose}
5. Tanggal & Durasi Peminjaman : ${dateRangeText} (${durationText})
6. Poin          : ${pointsText}

Tinjau Pengajuan:
${resolvedReviewUrl}

--
Email otomatis dari Enventory UNP. Mohon tidak membalas email ini.`;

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
      .info-label { padding-bottom: 2px !important; }
      .info-value { padding-top: 0 !important; padding-bottom: 10px !important; }
      .cta-btn { display: block !important; width: 100% !important; box-sizing: border-box !important; text-align: center !important; }
    }
  </style>
</head>
<body style="margin: 0; padding: 0; background-color: #F3F6FA; font-family: 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #14231F; -webkit-font-smoothing: antialiased;">
  <span style="display: none; max-height: 0; overflow: hidden; opacity: 0; mso-hide: all;">
    Pengajuan baru #${escapeHtml(safeRequestId)} dari ${escapeHtml(displayName)} (${escapeHtml(displayItemName)}) menunggu persetujuan Kadep.
  </span>

  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="email-wrapper" style="background-color: #F3F6FA; padding: 32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="email-card" style="max-width: 600px; width: 100%; background-color: #FFFFFF; border-radius: 16px; border: 1px solid #E2E8F0; overflow: hidden; box-shadow: 0 4px 16px rgba(30, 63, 112, 0.06);">

          <!-- Header -->
          <tr>
            <td class="email-header" style="background: linear-gradient(135deg, #1E3F70 0%, #152D52 100%); background-color: #1E3F70; padding: 26px 32px; color: #FFFFFF;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td>
                    <div style="font-size: 11px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: #BFDBFE; margin-bottom: 6px;">
                      Enventory • Departemen Bahasa Inggris UNP
                    </div>
                    <h1 style="margin: 0; font-size: 20px; line-height: 1.35; font-weight: 700; color: #FFFFFF;">
                      Pengajuan Peminjaman Baru #${escapeHtml(safeRequestId)}
                    </h1>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Intro -->
          <tr>
            <td class="email-body" style="padding: 28px 32px;">
              <p style="margin: 0 0 14px 0; font-size: 15px; line-height: 1.6; color: #14231F;">
                Yth. <strong>${escapeHtml(kadepName)}</strong>,
              </p>
              <p style="margin: 0 0 22px 0; font-size: 14.5px; line-height: 1.6; color: #4A5B56;">
                Terdapat permohonan peminjaman barang inventaris baru yang membutuhkan tinjauan dan keputusan Anda. Berikut ringkasan lengkap pengajuannya:
              </p>

              <!-- Detail Card: Urutan sesuai spesifikasi -->
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color: #F8FAFC; border: 1px solid #E2E8F0; border-radius: 12px; overflow: hidden;">
                <tr>
                  <td style="padding: 18px 20px;">
                    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse: collapse;">

                      <!-- 1. Nama Peminjam -->
                      <tr>
                        <td class="info-label" width="38%" valign="top" style="padding: 9px 8px 9px 0; font-size: 13px; color: #64748B; border-bottom: 1px solid #E2E8F0;">
                          Nama Peminjam
                        </td>
                        <td class="info-value" width="62%" valign="top" style="padding: 9px 0; font-size: 14px; font-weight: 700; color: #14231F; border-bottom: 1px solid #E2E8F0;">
                          ${escapeHtml(displayName)}
                        </td>
                      </tr>

                      <!-- 2. NIM -->
                      <tr>
                        <td class="info-label" width="38%" valign="top" style="padding: 9px 8px 9px 0; font-size: 13px; color: #64748B; border-bottom: 1px solid #E2E8F0;">
                          NIM
                        </td>
                        <td class="info-value" width="62%" valign="top" style="padding: 9px 0; font-size: 14px; font-weight: 600; color: #14231F; border-bottom: 1px solid #E2E8F0;">
                          ${escapeHtml(displayNim)}
                        </td>
                      </tr>

                      <!-- 3. Jurusan -->
                      <tr>
                        <td class="info-label" width="38%" valign="top" style="padding: 9px 8px 9px 0; font-size: 13px; color: #64748B; border-bottom: 1px solid #E2E8F0;">
                          Jurusan
                        </td>
                        <td class="info-value" width="62%" valign="top" style="padding: 9px 0; font-size: 14px; font-weight: 600; color: #14231F; border-bottom: 1px solid #E2E8F0;">
                          ${escapeHtml(displayJurusan)}
                        </td>
                      </tr>

                      <!-- 4. Detail Barang -->
                      <tr>
                        <td class="info-label" width="38%" valign="top" style="padding: 11px 8px 11px 0; font-size: 13px; color: #64748B; border-bottom: 1px solid #E2E8F0;">
                          Detail Barang
                        </td>
                        <td class="info-value" width="62%" valign="top" style="padding: 11px 0; font-size: 14px; color: #14231F; border-bottom: 1px solid #E2E8F0;">
                          <div style="font-weight: 700; color: #1E3F70;">${escapeHtml(displayItemName)}</div>
                          <div style="margin-top: 3px; font-size: 12.5px; color: #4A5B56;">
                            Kategori: ${escapeHtml(displayCategory)} &bull; Kondisi: ${escapeHtml(displayCondition)}
                          </div>
                          <div style="margin-top: 6px; padding: 8px 10px; background-color: #FFFFFF; border: 1px solid #E2E8F0; border-radius: 6px; font-size: 12.5px; color: #334155; font-style: italic;">
                            Keperluan: &ldquo;${escapeHtml(displayPurpose)}&rdquo;
                          </div>
                        </td>
                      </tr>

                      <!-- 5. Tanggal dan Durasi Peminjaman -->
                      <tr>
                        <td class="info-label" width="38%" valign="top" style="padding: 11px 8px 11px 0; font-size: 13px; color: #64748B; border-bottom: 1px solid #E2E8F0;">
                          Tanggal &amp; Durasi Peminjaman
                        </td>
                        <td class="info-value" width="62%" valign="top" style="padding: 11px 0; font-size: 14px; color: #14231F; border-bottom: 1px solid #E2E8F0;">
                          <div style="font-weight: 600;">${escapeHtml(dateRangeText)}</div>
                          <div style="margin-top: 4px;">
                            <span style="display: inline-block; background-color: #E0EAFF; color: #1E3F70; font-size: 12px; font-weight: 700; padding: 2px 10px; border-radius: 999px;">
                              Durasi: ${escapeHtml(durationText)}
                            </span>
                          </div>
                        </td>
                      </tr>

                      <!-- 6. Poin -->
                      <tr>
                        <td class="info-label" width="38%" valign="top" style="padding: 11px 8px 4px 0; font-size: 13px; color: #64748B;">
                          Poin Peminjam
                        </td>
                        <td class="info-value" width="62%" valign="top" style="padding: 11px 0 4px 0; font-size: 14px; color: #14231F;">
                          <span style="display: inline-block; background-color: #F3E8FF; color: #6B21A8; border: 1px solid #E9D5FF; font-size: 13px; font-weight: 700; padding: 3px 11px; border-radius: 999px;">
                            ${escapeHtml(pointsText)}
                          </span>
                        </td>
                      </tr>

                    </table>
                  </td>
                </tr>
              </table>

              <!-- 7. CTA Button -->
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top: 26px;">
                <tr>
                  <td align="center">
                    <a href="${escapeHtml(resolvedReviewUrl)}"
                       target="_blank"
                       class="cta-btn"
                       style="display: inline-block; background-color: #1E3F70; color: #FFFFFF; font-size: 15px; font-weight: 700; text-decoration: none; padding: 13px 30px; border-radius: 10px; box-shadow: 0 2px 6px rgba(30, 63, 112, 0.25);">
                      Tinjau Pengajuan
                    </a>
                  </td>
                </tr>
              </table>

              <p style="margin: 18px 0 0 0; font-size: 12px; line-height: 1.5; color: #64748B; text-align: center;">
                Jika tombol di atas tidak berfungsi, salin dan buka tautan berikut di browser Anda:<br />
                <a href="${escapeHtml(resolvedReviewUrl)}" style="color: #1E3F70; word-break: break-all;">${escapeHtml(resolvedReviewUrl)}</a>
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

  return {
    subject,
    text,
    html,
    reviewUrl: resolvedReviewUrl,
  };
}

/**
 * Membangun satu email gabungan untuk keranjang berisi lebih dari satu barang,
 * agar Kadep tidak menerima satu email per barang.
 */
export function buildNewLoanCartKadepEmail({
  cartId,
  kadepName = "Ketua Departemen",
  borrowerName,
  borrowerNim,
  borrowerJurusan,
  purpose,
  pointBalance = 0,
  items = [],
  clientUrl = null,
}) {
  const displayName = String(borrowerName || "-").trim() || "-";
  const displayNim = String(borrowerNim || "").trim() || "Belum diisi";
  const displayJurusan = String(borrowerJurusan || "").trim() || "Belum diisi";
  const displayPurpose = String(purpose || "-").trim() || "-";
  const numericPoints = Number.isFinite(Number(pointBalance)) ? Number(pointBalance) : 0;
  const pointsText = `${numericPoints} Poin (${getLevelMeta(numericPoints).label})`;
  const cartLabel = cartId ? `Keranjang #${cartId}` : "Keranjang";

  const entries = items.map((it) => {
    const duration =
      Number(it.durationDays) ||
      Math.max(1, Math.round((new Date(it.plannedEndAt).getTime() - new Date(it.plannedStartAt).getTime()) / DAY_MS));
    return {
      requestId: Number(it.requestId),
      itemName: String(it.itemName || "-").trim() || "-",
      category: String(it.categoryName || "-").trim() || "-",
      condition: CONDITION_LABELS[it.itemCondition] || it.itemCondition || "Baik",
      dateRange: formatLoanDateRangeWib(it.plannedStartAt, it.plannedEndAt),
      durationText: `${duration} hari`,
      reviewUrl: buildKadepApprovalDetailUrl(it.requestId, clientUrl),
    };
  });
  const reviewUrl = entries[0]?.reviewUrl || `${resolveClientBaseUrl(clientUrl)}/kadep/antrean`;
  const itemNames = entries.map((e) => e.itemName).join(", ");

  const subject = `[Enventory UNP] Pengajuan Peminjaman Baru: ${entries.length} barang (${itemNames}) oleh ${displayName}`;

  const itemLines = entries
    .map(
      (e, i) =>
        `${i + 1}. ${e.itemName} (${e.category}, Kondisi: ${e.condition}) - pengajuan #${e.requestId}\n` +
        `   ${e.dateRange} (${e.durationText})\n` +
        `   Tinjau: ${e.reviewUrl}`
    )
    .join("\n");

  const text = `Yth. ${kadepName},

Terdapat pengajuan peminjaman baru (${cartLabel}, ${entries.length} barang) yang menunggu tinjauan Anda:

Nama Peminjam : ${displayName}
NIM           : ${displayNim}
Jurusan       : ${displayJurusan}
Poin          : ${pointsText}
Keperluan     : ${displayPurpose}

Daftar barang:
${itemLines}

--
Email otomatis dari Enventory UNP. Mohon tidak membalas email ini.`;

  const infoRow = (label, value, { last = false } = {}) => `
                      <tr>
                        <td class="info-label" width="38%" valign="top" style="padding: 9px 8px 9px 0; font-size: 13px; color: #64748B;${last ? "" : " border-bottom: 1px solid #E2E8F0;"}">${label}</td>
                        <td class="info-value" width="62%" valign="top" style="padding: 9px 0; font-size: 14px; font-weight: 600; color: #14231F;${last ? "" : " border-bottom: 1px solid #E2E8F0;"}">${value}</td>
                      </tr>`;

  const itemCards = entries
    .map(
      (e, i) => `
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top: 12px; background-color: #FFFFFF; border: 1px solid #E2E8F0; border-radius: 12px;">
                <tr>
                  <td style="padding: 14px 18px;">
                    <div style="font-size: 12px; color: #64748B;">Barang ${i + 1} &bull; Pengajuan #${escapeHtml(e.requestId)}</div>
                    <div style="margin-top: 2px; font-size: 15px; font-weight: 700; color: #1E3F70;">${escapeHtml(e.itemName)}</div>
                    <div style="margin-top: 3px; font-size: 12.5px; color: #4A5B56;">Kategori: ${escapeHtml(e.category)} &bull; Kondisi: ${escapeHtml(e.condition)}</div>
                    <div style="margin-top: 6px; font-size: 13.5px; font-weight: 600; color: #14231F;">
                      ${escapeHtml(e.dateRange)}
                      <span style="display: inline-block; margin-left: 4px; background-color: #E0EAFF; color: #1E3F70; font-size: 12px; font-weight: 700; padding: 2px 10px; border-radius: 999px;">Durasi: ${escapeHtml(e.durationText)}</span>
                    </div>
                    <div style="margin-top: 8px; font-size: 13px;">
                      <a href="${escapeHtml(e.reviewUrl)}" target="_blank" style="color: #1E3F70; font-weight: 700; text-decoration: none;">Tinjau barang ini &rarr;</a>
                    </div>
                  </td>
                </tr>
              </table>`
    )
    .join("");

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
    ${escapeHtml(cartLabel)} dari ${escapeHtml(displayName)} berisi ${entries.length} barang (${escapeHtml(itemNames)}) menunggu persetujuan Kadep.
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
                Pengajuan Peminjaman Baru &ndash; ${escapeHtml(cartLabel)} (${entries.length} Barang)
              </h1>
            </td>
          </tr>

          <tr>
            <td class="email-body" style="padding: 28px 32px;">
              <p style="margin: 0 0 14px 0; font-size: 15px; line-height: 1.6; color: #14231F;">
                Yth. <strong>${escapeHtml(kadepName)}</strong>,
              </p>
              <p style="margin: 0 0 22px 0; font-size: 14.5px; line-height: 1.6; color: #4A5B56;">
                Terdapat pengajuan peminjaman <strong>${entries.length} barang</strong> dalam satu keranjang yang membutuhkan tinjauan dan keputusan Anda. Setiap barang dapat disetujui atau ditolak secara terpisah.
              </p>

              <!-- Data Peminjam -->
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color: #F8FAFC; border: 1px solid #E2E8F0; border-radius: 12px; overflow: hidden;">
                <tr>
                  <td style="padding: 18px 20px;">
                    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse: collapse;">
                      ${infoRow("Nama Peminjam", `<span style="font-weight: 700;">${escapeHtml(displayName)}</span>`)}
                      ${infoRow("NIM", escapeHtml(displayNim))}
                      ${infoRow("Jurusan", escapeHtml(displayJurusan))}
                      ${infoRow(
                        "Poin Peminjam",
                        `<span style="display: inline-block; background-color: #F3E8FF; color: #6B21A8; border: 1px solid #E9D5FF; font-size: 13px; font-weight: 700; padding: 3px 11px; border-radius: 999px;">${escapeHtml(pointsText)}</span>`
                      )}
                      ${infoRow(
                        "Keperluan",
                        `<span style="font-weight: 400; font-style: italic; color: #334155;">&ldquo;${escapeHtml(displayPurpose)}&rdquo;</span>`,
                        { last: true }
                      )}
                    </table>
                  </td>
                </tr>
              </table>

              <!-- Daftar Barang -->
              <h2 style="margin: 24px 0 0 0; font-size: 15px; font-weight: 700; color: #14231F;">Daftar barang (${entries.length})</h2>
              ${itemCards}

              <!-- CTA -->
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top: 26px;">
                <tr>
                  <td align="center">
                    <a href="${escapeHtml(reviewUrl)}"
                       target="_blank"
                       class="cta-btn"
                       style="display: inline-block; background-color: #1E3F70; color: #FFFFFF; font-size: 15px; font-weight: 700; text-decoration: none; padding: 13px 30px; border-radius: 10px; box-shadow: 0 2px 6px rgba(30, 63, 112, 0.25);">
                      Tinjau Pengajuan
                    </a>
                  </td>
                </tr>
              </table>

              <p style="margin: 18px 0 0 0; font-size: 12px; line-height: 1.5; color: #64748B; text-align: center;">
                Jika tombol di atas tidak berfungsi, salin dan buka tautan berikut di browser Anda:<br />
                <a href="${escapeHtml(reviewUrl)}" style="color: #1E3F70; word-break: break-all;">${escapeHtml(reviewUrl)}</a>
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

  return { subject, text, html, reviewUrl };
}

/**
 * Mengambil detail pengajuan peminjaman beserta identitas peminjam,
 * detail barang, dan saldo poin untuk kebutuhan notifikasi ke Kadep.
 */
export async function getLoanNotificationContext(requestId, client = db) {
  const { rows } = await client.query(
    `SELECT
       r.request_id,
       r.cart_id,
       r.borrower_id,
       r.item_id,
       r.purpose,
       r.planned_start_at,
       r.planned_end_at,
       r.submitted_at,
       r.request_status,
       u.full_name AS borrower_name,
       u.email AS borrower_email,
       u.nim AS borrower_nim,
       u.jurusan AS borrower_jurusan,
       i.item_name,
       i.item_condition,
       c.category_name,
       COALESCE(ug.point_balance, 0)::int AS point_balance,
       COALESCE(ug.discipline_level, 'beginner') AS discipline_level
     FROM loan_requests r
     JOIN users u ON u.user_id = r.borrower_id
     JOIN items i ON i.item_id = r.item_id
     JOIN item_categories c ON c.category_id = i.category_id
     LEFT JOIN user_gamifications ug ON ug.user_id = r.borrower_id
    WHERE r.request_id = $1`,
    [requestId]
  );

  const row = rows[0];
  if (!row) return null;

  const durationDays = Math.max(
    1,
    Math.round((new Date(row.planned_end_at).getTime() - new Date(row.planned_start_at).getTime()) / DAY_MS)
  );

  return {
    ...row,
    duration_days: durationDays,
  };
}

/**
 * Mengambil seluruh akun Kadep yang aktif, sudah disetujui, tidak terhapus,
 * dan tidak sedang dibekukan.
 */
export async function getActiveKadepRecipients(client = db) {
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
      ORDER BY u.user_id ASC`,
    [ROLES.KADEP]
  );
  return rows;
}

/**
 * Mengirim notifikasi email pengajuan peminjaman baru ke semua Kadep aktif.
 */
export async function sendNewLoanNotificationToKadepNow({
  requestId,
  requestIds = null,
  mailer = null,
  clientUrl = null,
  client = db,
  skipUserIds = null,
} = {}) {
  // Beberapa pengajuan dari satu keranjang digabung menjadi satu email per Kadep.
  const ids = Array.isArray(requestIds) && requestIds.length > 0 ? requestIds : [requestId];
  const contexts = [];
  for (const id of ids) {
    const ctx = await getLoanNotificationContext(id, client);
    if (ctx) contexts.push(ctx);
  }
  const context = contexts[0];
  requestId = ids[0];
  if (!context) {
    return { requestId, total: 0, sent: 0, failed: 0, skipped: 0, sentUserIds: [], results: [], reason: "request_not_found" };
  }

  const allRecipients = await getActiveKadepRecipients(client);
  const recipients = skipUserIds
    ? allRecipients.filter((k) => !skipUserIds.has(k.user_id))
    : allRecipients;

  if (recipients.length === 0) {
    return { requestId, total: 0, sent: 0, failed: 0, skipped: 0, sentUserIds: [], results: [], reason: "no_active_kadep" };
  }

  const reviewUrl = buildKadepApprovalDetailUrl(context.request_id, clientUrl);
  const isCart = contexts.length > 1;
  const effectiveMailer = mailer || getTransporter();
  let sent = 0;
  let failed = 0;
  let skipped = 0;
  const sentUserIds = [];

  const settled = await Promise.allSettled(
    recipients.map(async (kadep) => {
      const emailContent = isCart ? buildNewLoanCartKadepEmail({
        cartId: context.cart_id,
        kadepName: kadep.full_name || "Ketua Departemen",
        borrowerName: context.borrower_name,
        borrowerNim: context.borrower_nim,
        borrowerJurusan: context.borrower_jurusan,
        purpose: context.purpose,
        pointBalance: context.point_balance,
        clientUrl,
        items: contexts.map((c) => ({
          requestId: c.request_id,
          itemName: c.item_name,
          categoryName: c.category_name,
          itemCondition: c.item_condition,
          plannedStartAt: c.planned_start_at,
          plannedEndAt: c.planned_end_at,
          durationDays: c.duration_days,
        })),
      }) : buildNewLoanKadepEmail({
        requestId: context.request_id,
        kadepName: kadep.full_name || "Ketua Departemen",
        borrowerName: context.borrower_name,
        borrowerNim: context.borrower_nim,
        borrowerJurusan: context.borrower_jurusan,
        itemName: context.item_name,
        categoryName: context.category_name,
        itemCondition: context.item_condition,
        purpose: context.purpose,
        plannedStartAt: context.planned_start_at,
        plannedEndAt: context.planned_end_at,
        durationDays: context.duration_days,
        pointBalance: context.point_balance,
        reviewUrl,
      });

      const sendResult = await sendEmail(
        {
          to: kadep.email,
          subject: emailContent.subject,
          text: emailContent.text,
          html: emailContent.html,
        },
        effectiveMailer
      );

      return { kadep, sendResult };
    })
  );

  const results = settled.map((outcome, index) => {
    const kadep = recipients[index];
    if (outcome.status === "fulfilled") {
      const { sendResult } = outcome.value;
      if (sendResult?.skipped) {
        skipped++;
        return { kadep_id: kadep.user_id, email: kadep.email, status: "skipped" };
      }
      sent++;
      sentUserIds.push(kadep.user_id);
      return {
        kadep_id: kadep.user_id,
        email: kadep.email,
        status: "sent",
        messageId: sendResult?.messageId,
      };
    }

    failed++;
    const errorMessage = outcome.reason?.message || String(outcome.reason);
    console.error(
      `Gagal mengirim email notifikasi pengajuan #${context.request_id} ke Kadep (${kadep.email}):`,
      errorMessage
    );
    return {
      kadep_id: kadep.user_id,
      email: kadep.email,
      status: "failed",
      error: errorMessage,
    };
  });

  // Catat ringkasan pengiriman notifikasi ke audit_logs (tanpa membatalkan transaksi jika gagal)
  if (sent > 0 || failed > 0) {
    for (const ctx of contexts) await client
      .query(
        `INSERT INTO audit_logs (actor_user_id, action_type, entity_type, entity_id, details)
         VALUES (NULL, 'notify_kadep_new_loan', 'loan_request', $1, $2)`,
        [
          ctx.request_id,
          JSON.stringify({
            request_id: ctx.request_id,
            cart_id: ctx.cart_id,
            combined_request_ids: isCart ? contexts.map((c) => c.request_id) : undefined,
            item_name: ctx.item_name,
            borrower_id: context.borrower_id,
            borrower_name: context.borrower_name,
            total_recipients: recipients.length,
            sent,
            failed,
            skipped,
            recipients: results.map((r) => ({ email: r.email, status: r.status })),
          }),
        ]
      )
      .catch((auditErr) => {
        console.error("Gagal mencatat audit log notifikasi Kadep:", auditErr.message);
      });
  }

  return {
    requestId: context.request_id,
    requestIds: contexts.map((c) => c.request_id),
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
      const result = await sendNewLoanNotificationToKadepNow({
        requestId: job.requestId,
        requestIds: job.requestIds,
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
        `[BackgroundJob] Error memproses notifikasi Kadep #${job.requestId} (percobaan ${attempt}/${job.maxAttempts}):`,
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
 * Menjadwalkan pengiriman notifikasi email ke Kadep secara asynchronous
 * (background job non-blocking) menggunakan antrean internal berbasis event-loop.
 *
 * Pemanggil (seperti endpoint POST /api/loans/request) langsung menerima kontrol
 * kembali tanpa menunggu koneksi SMTP selesai.
 */
export function enqueueNewLoanNotification(requestId, options = {}) {
  // Menerima satu ID atau array ID (pengajuan satu keranjang → satu email gabungan).
  const reqIds = (Array.isArray(requestId) ? requestId : [requestId]).map(Number);
  if (reqIds.length === 0 || reqIds.some((id) => !Number.isInteger(id) || id <= 0)) {
    return { queued: false, reason: "invalid_request_id" };
  }
  const reqId = reqIds[0];

  const inTest = isRunningInTestContext();
  if (inTest && !autoNotifyInTest && !options.mailer && !options.force) {
    return { queued: false, reason: "skipped_in_test_context" };
  }

  const job = {
    requestId: reqId,
    requestIds: reqIds,
    mailer: options.mailer || null,
    clientUrl: options.clientUrl || null,
    maxAttempts: options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
    retryDelayMs: options.retryDelayMs ?? DEFAULT_RETRY_BASE_MS,
  };

  pendingQueue.push(job);
  setImmediate(drainQueue);

  return { queued: true, requestId: reqId, requestIds: reqIds };
}

/**
 * Menunggu seluruh antrean background job notifikasi Kadep selesai diproses
 * (berguna untuk pengujian terintegrasi yang deterministik).
 */
export async function waitForKadepNotificationQueue() {
  // Beri kesempatan event-loop memicu setImmediate
  await new Promise((resolve) => setImmediate(resolve));
  while (activePromises.size > 0 || pendingQueue.length > 0) {
    await Promise.all([...activePromises]);
    await new Promise((resolve) => setImmediate(resolve));
  }
}

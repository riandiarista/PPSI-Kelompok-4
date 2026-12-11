/**
 * rewardWinnerNotificationService.js — Email ucapan selamat untuk pemenang periode reward.
 *
 * Dikirim setelah periode ditutup (otomatis oleh cron atau manual oleh Kadep) dan
 * pemenangnya tercatat di reward_awards (is_period_winner = TRUE).
 */

import db from "../config/db.js";
import { LEVEL_DISPLAY } from "../constants/pointRules.js";
import { getTransporter, sendEmail } from "./emailService.js";
import { escapeHtml, resolveClientBaseUrl } from "./kadepNotificationService.js";

const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_RETRY_BASE_MS = 1500;

const activePromises = new Set();
let autoNotifyInTest = false;

export function setAutoNotifyRewardWinnerInTest(enabled) {
  autoNotifyInTest = Boolean(enabled);
}

function isRunningInTestContext() {
  return Boolean(process.env.NODE_TEST_CONTEXT) || process.env.NODE_ENV === "test";
}

export function buildRewardPageUrl(clientBaseUrl = null) {
  return `${resolveClientBaseUrl(clientBaseUrl)}/peminjam/poin`;
}

// "2026-01-01" (DATE) -> "1 Januari 2026"
function formatDateOnly(value) {
  if (!value) return "-";
  const str = String(value).slice(0, 10);
  return new Intl.DateTimeFormat("id-ID", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${str}T00:00:00Z`));
}

function formatPeriodRange(startedAt, endedAt) {
  return `${formatDateOnly(startedAt)} – ${formatDateOnly(endedAt)}`;
}

/**
 * Membangun konten email (subject, text, html) untuk pemenang periode.
 */
export function buildRewardWinnerEmail({
  winnerName,
  periodName,
  startedAt,
  endedAt,
  rewardName,
  rewardDescription,
  points,
  level,
  onTimeCount = 0,
  participantCount = 0,
  note,
  rewardUrl,
}) {
  const displayName = String(winnerName || "").trim() || "Peminjam";
  const displayPeriod = String(periodName || "").trim() || "Periode Reward";
  const displayReward = String(rewardName || "").trim() || "Peminjam Paling Disiplin";
  const displayRewardDesc = String(rewardDescription || "").trim();
  const displayNote = String(note || "").trim();
  const numericPoints = Number(points) || 0;
  const levelMeta = LEVEL_DISPLAY[level] || LEVEL_DISPLAY.beginner;
  const onTime = Number(onTimeCount) || 0;
  const others = Math.max(0, (Number(participantCount) || 0) - 1);
  const rangeText = formatPeriodRange(startedAt, endedAt);
  const resolvedUrl = rewardUrl || buildRewardPageUrl();

  const subject = `🏆 Selamat! Anda Pemenang ${displayPeriod} – Enventory UNP`;

  const outrankText = others > 0
    ? `Anda berhasil mengungguli ${others} peminjam lain dengan perolehan poin tertinggi.`
    : "Anda meraih perolehan poin tertinggi pada periode ini.";

  const text = `Selamat, ${displayName}! 🏆

Anda terpilih sebagai PEMENANG ${displayPeriod} (${rangeText}) di Enventory – Departemen Bahasa Inggris UNP.
${outrankText}

Penghargaan     : ${displayReward}${displayRewardDesc ? `\n                  ${displayRewardDesc}` : ""}
Poin periode    : ${numericPoints} poin
Tepat waktu     : ${onTime}x pengembalian
Level akhir     : ${levelMeta.label}
${displayNote ? `\nPesan dari Ketua Departemen:\n"${displayNote}"\n` : ""}
Informasi pengambilan hadiah akan disampaikan oleh Departemen. Silakan hubungi ruang Tendik bila ada pertanyaan.

Poin semua peminjam telah direset untuk periode baru. Pertahankan kedisiplinan Anda!

Lihat Poin & Reward:
${resolvedUrl}

--
Email otomatis dari Enventory UNP. Mohon tidak membalas email ini.`;

  const stat = (value, label, { border = true } = {}) => `
                      <td class="stat-cell" width="33%" align="center" valign="top" style="padding: 16px 6px;${border ? " border-right: 1px solid #F1E3B8;" : ""}">
                        <div style="font-size: 26px; line-height: 1.1; font-weight: 800; color: #0B1F44;">${value}</div>
                        <div style="margin-top: 4px; font-size: 11px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; color: #8A6D1F;">${label}</div>
                      </td>`;

  const html = `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="X-UA-Compatible" content="IE=edge" />
  <title>${escapeHtml(subject)}</title>
  <style>
    @media only screen and (max-width: 620px) {
      .email-wrapper { padding: 14px 8px !important; }
      .email-card { border-radius: 14px !important; }
      .hero { padding: 34px 20px 30px !important; }
      .hero-title { font-size: 26px !important; }
      .email-body { padding: 24px 20px !important; }
      .stat-cell { display: block !important; width: 100% !important; border-right: 0 !important; border-bottom: 1px solid #F1E3B8 !important; }
      .stat-cell-last { border-bottom: 0 !important; }
      .cta-btn { display: block !important; width: 100% !important; box-sizing: border-box !important; text-align: center !important; }
    }
  </style>
</head>
<body style="margin: 0; padding: 0; background-color: #EEF1F7; font-family: 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #14231F; -webkit-font-smoothing: antialiased;">
  <span style="display: none; max-height: 0; overflow: hidden; opacity: 0; mso-hide: all;">
    Selamat ${escapeHtml(displayName)}! Anda pemenang ${escapeHtml(displayPeriod)} dengan ${numericPoints} poin.
  </span>

  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="email-wrapper" style="background-color: #EEF1F7; padding: 32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="email-card" style="max-width: 600px; width: 100%; background-color: #FFFFFF; border-radius: 20px; overflow: hidden; box-shadow: 0 10px 30px rgba(11, 31, 68, 0.12);">

          <!-- Hero -->
          <tr>
            <td class="hero" align="center" style="background: radial-gradient(circle at 50% 0%, #24427A 0%, #0B1F44 70%); background-color: #0B1F44; padding: 42px 32px 36px; color: #FFFFFF;">
              <div style="font-size: 11px; font-weight: 700; letter-spacing: 0.14em; text-transform: uppercase; color: #F5C451;">
                &#10022; Enventory &bull; Departemen Bahasa Inggris UNP &#10022;
              </div>

              <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin: 22px auto 0;">
                <tr>
                  <td align="center" valign="middle" style="width: 104px; height: 104px; border-radius: 52px; background: linear-gradient(145deg, #FDE68A 0%, #F5B82E 55%, #C98A0B 100%); background-color: #F5B82E; border: 4px solid rgba(255, 255, 255, 0.25); font-size: 52px; line-height: 104px; text-align: center;">
                    &#127942;
                  </td>
                </tr>
              </table>

              <div style="margin-top: 22px; font-size: 13px; font-weight: 700; letter-spacing: 0.2em; text-transform: uppercase; color: #F5C451;">
                Pemenang Periode
              </div>
              <h1 class="hero-title" style="margin: 8px 0 0; font-size: 32px; line-height: 1.2; font-weight: 800; color: #FFFFFF;">
                Selamat, ${escapeHtml(displayName)}!
              </h1>
              <p style="margin: 12px auto 0; max-width: 440px; font-size: 15px; line-height: 1.6; color: #C7D4EC;">
                Anda adalah peminjam paling disiplin pada
                <strong style="color: #FFFFFF;">${escapeHtml(displayPeriod)}</strong>.
              </p>
              <div style="margin-top: 16px;">
                <span style="display: inline-block; background-color: rgba(245, 196, 81, 0.15); border: 1px solid rgba(245, 196, 81, 0.5); color: #FDE68A; font-size: 12.5px; font-weight: 600; padding: 5px 14px; border-radius: 999px;">
                  &#128197; ${escapeHtml(rangeText)}
                </span>
              </div>
            </td>
          </tr>

          <!-- Garis emas -->
          <tr>
            <td style="height: 5px; line-height: 5px; font-size: 0; background: linear-gradient(90deg, #C98A0B, #FDE68A, #C98A0B); background-color: #F5B82E;">&nbsp;</td>
          </tr>

          <tr>
            <td class="email-body" style="padding: 30px 32px;">
              <p style="margin: 0 0 22px; font-size: 15px; line-height: 1.65; color: #334155; text-align: center;">
                ${escapeHtml(outrankText)} Terima kasih telah selalu mengembalikan barang tepat waktu
                dan menjaga inventaris departemen dengan baik.
              </p>

              <!-- Statistik -->
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color: #FFFBEB; border: 1px solid #F1E3B8; border-radius: 14px;">
                <tr>
                  ${stat(`${numericPoints}`, "Poin periode")}
                  ${stat(`${onTime}&times;`, "Tepat waktu")}
                  <td class="stat-cell stat-cell-last" width="33%" align="center" valign="top" style="padding: 16px 6px;">
                    <div style="font-size: 26px; line-height: 1.1;">${levelMeta.badge}</div>
                    <div style="margin-top: 4px; font-size: 11px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; color: #8A6D1F;">${escapeHtml(levelMeta.label)}</div>
                  </td>
                </tr>
              </table>

              <!-- Kartu penghargaan -->
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top: 20px; border: 2px dashed #E9C46A; border-radius: 14px;">
                <tr>
                  <td style="padding: 20px 22px;">
                    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                      <tr>
                        <td width="56" valign="top" style="font-size: 34px; line-height: 1;">&#127873;</td>
                        <td valign="top">
                          <div style="font-size: 11px; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; color: #8A6D1F;">Penghargaan Anda</div>
                          <div style="margin-top: 4px; font-size: 18px; font-weight: 800; color: #0B1F44;">${escapeHtml(displayReward)}</div>
                          ${displayRewardDesc ? `<div style="margin-top: 4px; font-size: 13.5px; line-height: 1.55; color: #4A5B56;">${escapeHtml(displayRewardDesc)}</div>` : ""}
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>
              </table>

              ${displayNote ? `
              <!-- Pesan Kadep -->
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top: 20px; background-color: #F1F5FB; border-left: 4px solid #1E3F70; border-radius: 0 12px 12px 0;">
                <tr>
                  <td style="padding: 16px 20px;">
                    <div style="font-size: 12px; font-weight: 700; color: #1E3F70;">&#128172; Pesan dari Ketua Departemen</div>
                    <div style="margin-top: 6px; font-size: 14px; line-height: 1.6; font-style: italic; color: #334155;">&ldquo;${escapeHtml(displayNote)}&rdquo;</div>
                  </td>
                </tr>
              </table>` : ""}

              <!-- Info -->
              <h2 style="margin: 26px 0 10px; font-size: 15px; font-weight: 700; color: #14231F;">Apa selanjutnya?</h2>
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="font-size: 13.5px; line-height: 1.6; color: #4A5B56;">
                <tr>
                  <td width="28" valign="top" style="padding: 4px 0;">&#128205;</td>
                  <td valign="top" style="padding: 4px 0;">Informasi pengambilan hadiah akan disampaikan oleh Departemen. Hubungi ruang Tendik bila ada pertanyaan.</td>
                </tr>
                <tr>
                  <td width="28" valign="top" style="padding: 4px 0;">&#128260;</td>
                  <td valign="top" style="padding: 4px 0;">Poin semua peminjam telah direset untuk periode baru. Penghargaan ini tetap tercatat di riwayat Anda.</td>
                </tr>
                <tr>
                  <td width="28" valign="top" style="padding: 4px 0;">&#11088;</td>
                  <td valign="top" style="padding: 4px 0;">Pertahankan kedisiplinan Anda dan raih gelar juara lagi di periode berikutnya!</td>
                </tr>
              </table>

              <!-- CTA -->
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top: 26px;">
                <tr>
                  <td align="center">
                    <a href="${escapeHtml(resolvedUrl)}"
                       target="_blank"
                       class="cta-btn"
                       style="display: inline-block; background: linear-gradient(135deg, #F5C451 0%, #E0A21A 100%); background-color: #E9B23A; color: #0B1F44; font-size: 15px; font-weight: 800; text-decoration: none; padding: 14px 34px; border-radius: 12px; box-shadow: 0 4px 12px rgba(224, 162, 26, 0.35);">
                      Lihat Poin &amp; Reward Saya &rarr;
                    </a>
                  </td>
                </tr>
              </table>

              <p style="margin: 18px 0 0; font-size: 12px; line-height: 1.5; color: #64748B; text-align: center;">
                Jika tombol tidak berfungsi, buka tautan berikut:<br />
                <a href="${escapeHtml(resolvedUrl)}" style="color: #1E3F70; word-break: break-all;">${escapeHtml(resolvedUrl)}</a>
              </p>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="background-color: #0B1F44; padding: 18px 32px; text-align: center;">
              <p style="margin: 0; font-size: 12px; line-height: 1.6; color: #93A4C3;">
                Email ini dikirim otomatis oleh sistem <strong style="color: #F5C451;">Enventory UNP</strong>.<br />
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

  return { subject, text, html, rewardUrl: resolvedUrl };
}

/**
 * Data pemenang beserta statistik periodenya, berdasarkan award_id.
 */
export async function getRewardWinnerContext(awardId, client = db) {
  const { rows } = await client.query(
    `SELECT ra.award_id, ra.period_id, ra.user_id, ra.note, ra.is_period_winner,
            COALESCE(ra.winner_name, u.full_name) AS winner_name,
            ra.winner_points, ra.winner_level,
            u.email AS winner_email,
            r.reward_name, r.description AS reward_description,
            rp.period_name, rp.started_at::text AS started_at, rp.ended_at::text AS ended_at,
            (SELECT COUNT(*)::int FROM point_transactions pt
              WHERE pt.user_id = ra.user_id AND pt.transaction_type = 'on_time_return'
                AND pt.created_at >= rp.started_at::timestamp AT TIME ZONE 'Asia/Jakarta'
                AND pt.created_at < LEAST((rp.ended_at + 1)::timestamp AT TIME ZONE 'Asia/Jakarta', rp.finalized_at)
            ) AS on_time_count,
            (SELECT COUNT(DISTINCT pt.user_id)::int FROM point_transactions pt
              WHERE pt.transaction_type <> 'period_reset'
                AND pt.created_at >= rp.started_at::timestamp AT TIME ZONE 'Asia/Jakarta'
                AND pt.created_at < LEAST((rp.ended_at + 1)::timestamp AT TIME ZONE 'Asia/Jakarta', rp.finalized_at)
            ) AS participant_count
       FROM reward_awards ra
       JOIN users u ON u.user_id = ra.user_id
       JOIN rewards r ON r.reward_id = ra.reward_id
       JOIN reward_periods rp ON rp.period_id = ra.period_id
      WHERE ra.award_id = $1`,
    [awardId]
  );
  return rows[0];
}

/**
 * Mengirim email ucapan selamat ke pemenang periode (langsung, tanpa antrean).
 */
export async function sendRewardWinnerNotificationNow({ awardId, mailer = null, clientUrl = null, client = db } = {}) {
  const base = { awardId, sent: 0, failed: 0, skipped: 0 };

  const context = await getRewardWinnerContext(awardId, client);
  if (!context) return { ...base, reason: "award_not_found" };
  if (!context.is_period_winner) return { ...base, reason: "not_period_winner" };

  const to = String(context.winner_email || "").trim();
  if (!to) return { ...base, reason: "winner_email_missing" };

  const content = buildRewardWinnerEmail({
    winnerName: context.winner_name,
    periodName: context.period_name,
    startedAt: context.started_at,
    endedAt: context.ended_at,
    rewardName: context.reward_name,
    rewardDescription: context.reward_description,
    points: context.winner_points,
    level: context.winner_level,
    onTimeCount: context.on_time_count,
    participantCount: context.participant_count,
    note: context.note,
    rewardUrl: buildRewardPageUrl(clientUrl),
  });

  let result;
  try {
    const sendResult = await sendEmail(
      { to, subject: content.subject, text: content.text, html: content.html },
      mailer || getTransporter()
    );
    result = sendResult?.skipped
      ? { ...base, skipped: 1, email: to, status: "skipped" }
      : { ...base, sent: 1, email: to, status: "sent", messageId: sendResult?.messageId };
  } catch (err) {
    console.error(`Gagal mengirim email pemenang periode ${context.period_id} ke ${to}:`, err.message);
    result = { ...base, failed: 1, email: to, status: "failed", error: err.message };
  }

  if (result.sent || result.failed) {
    await client
      .query(
        `INSERT INTO audit_logs (actor_user_id, action_type, entity_type, entity_id, details)
         VALUES (NULL, 'notify_reward_winner', 'reward_award', $1, $2)`,
        [
          context.award_id,
          JSON.stringify({
            period_id: context.period_id,
            period_name: context.period_name,
            winner_user_id: context.user_id,
            email: to,
            status: result.status,
            error: result.error,
          }),
        ]
      )
      .catch((auditErr) => console.error("Gagal mencatat audit log email pemenang:", auditErr.message));
  }

  return result;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Menjadwalkan email pemenang secara asynchronous (non-blocking) dengan retry.
 */
export function enqueueRewardWinnerNotification(awardId, options = {}) {
  const id = Number(awardId);
  if (!Number.isInteger(id) || id <= 0) return { queued: false, reason: "invalid_award_id" };
  if (isRunningInTestContext() && !autoNotifyInTest && !options.mailer && !options.force) {
    return { queued: false, reason: "skipped_in_test_context" };
  }

  const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const retryDelayMs = options.retryDelayMs ?? DEFAULT_RETRY_BASE_MS;

  const job = (async () => {
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const result = await sendRewardWinnerNotificationNow({
          awardId: id,
          mailer: options.mailer || null,
          clientUrl: options.clientUrl || null,
        });
        if (!result.failed) return result;
      } catch (err) {
        console.error(`[BackgroundJob] Error email pemenang award #${id} (percobaan ${attempt}/${maxAttempts}):`, err.message);
      }
      if (attempt < maxAttempts) await sleep(retryDelayMs * attempt);
    }
  })().finally(() => activePromises.delete(job));

  activePromises.add(job);
  return { queued: true, awardId: id };
}

/** Menunggu semua job email pemenang selesai (untuk pengujian). */
export async function waitForRewardWinnerNotificationQueue() {
  while (activePromises.size > 0) {
    await Promise.all([...activePromises]);
  }
}

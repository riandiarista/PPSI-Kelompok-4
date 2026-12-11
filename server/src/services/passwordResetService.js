/**
 * passwordResetService.js — Lupa kata sandi (reset mandiri lewat email)
 *
 * Alur:
 *   1. POST /api/auth/forgot-password { email }
 *      Selalu membalas pesan yang sama agar email terdaftar tidak bisa ditebak.
 *      Bila akun memenuhi syarat, email berisi tautan reset dikirim di latar belakang.
 *   2. POST /api/auth/reset-password/verify { token }  -> cek tautan masih berlaku
 *   3. POST /api/auth/reset-password { token, new_password }
 *      Mengganti kata sandi, membatalkan token lain, memutus sesi lama
 *      (users.password_changed_at), lalu mengirim email pemberitahuan.
 *
 * Keamanan:
 *   - Token acak 32 byte; yang disimpan hanya hash SHA-256-nya.
 *   - Sekali pakai, kedaluwarsa (default 60 menit, PASSWORD_RESET_TTL_MINUTES).
 *   - Batas permintaan: per akun (3 / 15 menit) dan per IP (10 / 15 menit).
 */

import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import db from "../config/db.js";
import { sendEmail } from "./emailService.js";
import { escapeHtml, resolveClientBaseUrl } from "./kadepNotificationService.js";

export const MIN_PASSWORD_LENGTH = 6;
export const GENERIC_FORGOT_MESSAGE =
  "Jika email tersebut terdaftar, tautan untuk mengatur ulang kata sandi telah dikirim. Periksa kotak masuk atau folder spam Anda.";

const RATE_WINDOW_MS = 15 * 60 * 1000;
const MAX_PER_ACCOUNT = 3;
const MAX_PER_IP = 10;
const ipHits = new Map();

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function ttlMinutes() {
  const n = Number(process.env.PASSWORD_RESET_TTL_MINUTES);
  return Number.isInteger(n) && n > 0 && n <= 24 * 60 ? n : 60;
}

export function hashResetToken(token) {
  return crypto.createHash("sha256").update(String(token)).digest("hex");
}

export function buildResetUrl(token, clientBaseUrl = null) {
  return `${resolveClientBaseUrl(clientBaseUrl)}/reset-password?token=${encodeURIComponent(token)}`;
}

/** Batas permintaan per IP (di memori). Mengembalikan true bila masih boleh. */
function allowIp(ip, now = Date.now()) {
  if (!ip) return true;
  const hits = (ipHits.get(ip) || []).filter((t) => now - t < RATE_WINDOW_MS);
  if (hits.length >= MAX_PER_IP) {
    ipHits.set(ip, hits);
    return false;
  }
  hits.push(now);
  ipHits.set(ip, hits);
  // Bersihkan entri lama sesekali agar Map tidak terus membesar
  if (ipHits.size > 5000) {
    for (const [key, list] of ipHits) {
      if (!list.some((t) => now - t < RATE_WINDOW_MS)) ipHits.delete(key);
    }
  }
  return true;
}

/** Hanya untuk pengujian. */
export function resetPasswordRateLimits() {
  ipHits.clear();
}

// ─── Template email ─────────────────────────────────────────────────────────

function emailShell({ title, preheader, bodyHtml }) {
  return `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title)}</title>
  <style>
    @media only screen and (max-width: 620px) {
      .email-wrapper { padding: 16px 10px !important; }
      .email-body { padding: 22px 20px !important; }
      .cta-btn { display: block !important; width: 100% !important; box-sizing: border-box !important; text-align: center !important; }
    }
  </style>
</head>
<body style="margin: 0; padding: 0; background-color: #F3F6FA; font-family: 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #14231F;">
  <span style="display: none; max-height: 0; overflow: hidden; opacity: 0;">${escapeHtml(preheader)}</span>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="email-wrapper" style="background-color: #F3F6FA; padding: 32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width: 560px; width: 100%; background-color: #FFFFFF; border-radius: 16px; border: 1px solid #E2E8F0; overflow: hidden;">
          <tr>
            <td style="background-color: #0B1F44; padding: 22px 32px;">
              <div style="font-size: 11px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: #BFDBFE;">Enventory &bull; Departemen Bahasa Inggris UNP</div>
              <h1 style="margin: 6px 0 0; font-size: 20px; line-height: 1.35; font-weight: 700; color: #FFFFFF;">${escapeHtml(title)}</h1>
            </td>
          </tr>
          <tr>
            <td class="email-body" style="padding: 28px 32px; font-size: 14.5px; line-height: 1.65; color: #334155;">
              ${bodyHtml}
            </td>
          </tr>
          <tr>
            <td style="background-color: #F8FAFC; border-top: 1px solid #E2E8F0; padding: 16px 32px; text-align: center; font-size: 12px; line-height: 1.5; color: #71827D;">
              Email ini dikirim otomatis oleh sistem <strong>Enventory UNP</strong>. Mohon tidak membalas email ini.
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export function buildResetPasswordEmail({ name, resetUrl, minutes }) {
  const displayName = String(name || "").trim() || "Pengguna";
  const subject = "[Enventory UNP] Atur ulang kata sandi Anda";
  const text = `Halo ${displayName},

Kami menerima permintaan untuk mengatur ulang kata sandi akun Enventory Anda.
Buka tautan berikut untuk membuat kata sandi baru (berlaku ${minutes} menit dan hanya dapat dipakai sekali):

${resetUrl}

Jika Anda tidak meminta reset kata sandi, abaikan email ini. Kata sandi Anda tidak akan berubah.

--
Email otomatis dari Enventory UNP. Mohon tidak membalas email ini.`;

  const html = emailShell({
    title: "Atur Ulang Kata Sandi",
    preheader: `Tautan reset kata sandi Anda berlaku ${minutes} menit.`,
    bodyHtml: `
      <p style="margin: 0 0 14px;">Halo <strong>${escapeHtml(displayName)}</strong>,</p>
      <p style="margin: 0 0 20px;">Kami menerima permintaan untuk mengatur ulang kata sandi akun Enventory Anda. Klik tombol di bawah untuk membuat kata sandi baru.</p>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
        <tr>
          <td align="center">
            <a href="${escapeHtml(resetUrl)}" target="_blank" class="cta-btn"
               style="display: inline-block; background-color: #1E3F70; color: #FFFFFF; font-size: 15px; font-weight: 700; text-decoration: none; padding: 13px 30px; border-radius: 10px;">
              Buat Kata Sandi Baru
            </a>
          </td>
        </tr>
      </table>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top: 22px; background-color: #FEF6E6; border: 1px solid #FFE8B8; border-radius: 10px;">
        <tr>
          <td style="padding: 12px 16px; font-size: 13px; color: #855302;">
            &#9203; Tautan berlaku <strong>${minutes} menit</strong> dan hanya dapat dipakai satu kali.
          </td>
        </tr>
      </table>
      <p style="margin: 18px 0 0; font-size: 13px; color: #64748B;">Jika Anda tidak meminta reset kata sandi, abaikan email ini. Kata sandi Anda tidak akan berubah.</p>
      <p style="margin: 16px 0 0; font-size: 12px; color: #64748B;">
        Jika tombol tidak berfungsi, salin tautan berikut ke browser:<br />
        <a href="${escapeHtml(resetUrl)}" style="color: #1E3F70; word-break: break-all;">${escapeHtml(resetUrl)}</a>
      </p>`,
  });
  return { subject, text, html };
}

export function buildGoogleAccountEmail({ name, loginUrl }) {
  const displayName = String(name || "").trim() || "Pengguna";
  const subject = "[Enventory UNP] Akun Anda masuk dengan Google";
  const text = `Halo ${displayName},

Kami menerima permintaan reset kata sandi untuk email ini. Akun Enventory Anda terdaftar melalui Google sehingga tidak memakai kata sandi.
Silakan masuk dengan tombol "Lanjutkan dengan Google" di halaman login:

${loginUrl}

Jika Anda tidak meminta ini, abaikan email ini.`;

  const html = emailShell({
    title: "Akun Anda Masuk dengan Google",
    preheader: "Akun Anda tidak memakai kata sandi. Masuk dengan Google.",
    bodyHtml: `
      <p style="margin: 0 0 14px;">Halo <strong>${escapeHtml(displayName)}</strong>,</p>
      <p style="margin: 0 0 14px;">Kami menerima permintaan reset kata sandi untuk email ini. Akun Enventory Anda terdaftar melalui <strong>Google</strong>, sehingga tidak memakai kata sandi.</p>
      <p style="margin: 0 0 20px;">Silakan masuk dengan tombol <strong>&ldquo;Lanjutkan dengan Google&rdquo;</strong> di halaman login.</p>
      <p style="text-align: center; margin: 0;">
        <a href="${escapeHtml(loginUrl)}" target="_blank" class="cta-btn"
           style="display: inline-block; background-color: #1E3F70; color: #FFFFFF; font-size: 15px; font-weight: 700; text-decoration: none; padding: 13px 30px; border-radius: 10px;">
          Ke Halaman Login
        </a>
      </p>
      <p style="margin: 18px 0 0; font-size: 13px; color: #64748B;">Jika Anda tidak meminta ini, abaikan email ini.</p>`,
  });
  return { subject, text, html };
}

export function buildPasswordChangedEmail({ name, changedAt }) {
  const displayName = String(name || "").trim() || "Pengguna";
  const when = new Intl.DateTimeFormat("id-ID", {
    dateStyle: "long",
    timeStyle: "short",
    timeZone: "Asia/Jakarta",
  }).format(new Date(changedAt)) + " WIB";
  const subject = "[Enventory UNP] Kata sandi Anda telah diubah";
  const text = `Halo ${displayName},

Kata sandi akun Enventory Anda berhasil diubah pada ${when}. Semua sesi login sebelumnya telah diakhiri.

Jika Anda tidak melakukan perubahan ini, segera hubungi Tenaga Kependidikan (Tendik) Departemen Bahasa Inggris.`;

  const html = emailShell({
    title: "Kata Sandi Telah Diubah",
    preheader: `Kata sandi akun Anda diubah pada ${when}.`,
    bodyHtml: `
      <p style="margin: 0 0 14px;">Halo <strong>${escapeHtml(displayName)}</strong>,</p>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-bottom: 16px; background-color: #ECFDF5; border: 1px solid #A7F3D0; border-radius: 10px;">
        <tr>
          <td style="padding: 12px 16px; font-size: 13.5px; color: #14532D;">
            &#10003; Kata sandi berhasil diubah pada <strong>${escapeHtml(when)}</strong>.
          </td>
        </tr>
      </table>
      <p style="margin: 0 0 14px;">Demi keamanan, semua sesi login sebelumnya telah diakhiri. Silakan masuk kembali dengan kata sandi baru Anda.</p>
      <p style="margin: 0; font-size: 13px; color: #B91C1C;">Jika Anda <strong>tidak</strong> melakukan perubahan ini, segera hubungi Tenaga Kependidikan (Tendik) Departemen Bahasa Inggris.</p>`,
  });
  return { subject, text, html };
}

function sendInBackground(to, content, label) {
  sendEmail({ to, ...content }).catch((err) => {
    console.error(`Gagal mengirim email ${label} ke ${to}:`, err.message);
  });
}

// ─── Logika utama ───────────────────────────────────────────────────────────

/**
 * Meminta tautan reset. Tidak pernah membocorkan apakah email terdaftar.
 * Melempar 429 hanya bila batas per IP terlampaui.
 */
export async function requestPasswordReset({ email, ip = null, clientUrl = null }) {
  const normalized = String(email || "").trim().toLowerCase();
  if (!normalized || normalized.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
    throw httpError(400, "Masukkan alamat email yang valid");
  }
  if (!allowIp(ip)) {
    throw httpError(429, "Terlalu banyak permintaan. Silakan coba lagi dalam 15 menit.");
  }

  const { rows: [user] } = await db.query(
    `SELECT user_id, full_name, email, password_hash, auth_provider
       FROM users
      WHERE LOWER(email) = $1 AND deleted_at IS NULL AND is_active AND registration_status = 'approved'`,
    [normalized]
  );
  if (!user) return { sent: false, reason: "not_eligible" };

  // Akun Google tanpa kata sandi: beri tahu cara masuk yang benar
  if (!user.password_hash) {
    sendInBackground(
      user.email,
      buildGoogleAccountEmail({ name: user.full_name, loginUrl: `${resolveClientBaseUrl(clientUrl)}/login` }),
      "info akun Google"
    );
    return { sent: true, reason: "google_account" };
  }

  const { rows: [recent] } = await db.query(
    `SELECT COUNT(*)::int AS n FROM password_reset_tokens
      WHERE user_id = $1 AND created_at > NOW() - make_interval(secs => $2)`,
    [user.user_id, RATE_WINDOW_MS / 1000]
  );
  if (recent.n >= MAX_PER_ACCOUNT) return { sent: false, reason: "rate_limited" };

  const minutes = ttlMinutes();
  const token = crypto.randomBytes(32).toString("base64url");

  // Hanya tautan terbaru yang berlaku
  await db.query(
    "UPDATE password_reset_tokens SET used_at = NOW() WHERE user_id = $1 AND used_at IS NULL",
    [user.user_id]
  );
  await db.query(
    `INSERT INTO password_reset_tokens (user_id, token_hash, expires_at, requested_ip)
     VALUES ($1, $2, NOW() + make_interval(mins => $3), $4)`,
    [user.user_id, hashResetToken(token), minutes, ip]
  );
  await db.query(
    `INSERT INTO audit_logs (actor_user_id, action_type, entity_type, entity_id, details)
     VALUES (NULL, 'request_password_reset', 'user', $1, $2)`,
    [user.user_id, JSON.stringify({ self_action: true, email: user.email, ip })]
  );

  sendInBackground(
    user.email,
    buildResetPasswordEmail({ name: user.full_name, resetUrl: buildResetUrl(token, clientUrl), minutes }),
    "reset kata sandi"
  );
  return { sent: true, reason: "reset_link", token };
}

async function findValidToken(client, token, { lock = false } = {}) {
  if (!token || typeof token !== "string" || token.length > 200) return null;
  const { rows: [row] } = await client.query(
    `SELECT t.token_id, t.user_id, u.full_name, u.email
       FROM password_reset_tokens t
       JOIN users u ON u.user_id = t.user_id
      WHERE t.token_hash = $1 AND t.used_at IS NULL AND t.expires_at > NOW()
        AND u.deleted_at IS NULL AND u.is_active AND u.registration_status = 'approved'
        AND u.password_hash IS NOT NULL
      ${lock ? "FOR UPDATE OF t" : ""}`,
    [hashResetToken(token)]
  );
  return row || null;
}

function maskEmail(email) {
  const [local, domain] = String(email).split("@");
  if (!domain) return email;
  const visible = local.slice(0, Math.min(2, local.length));
  return `${visible}${"*".repeat(Math.max(1, local.length - visible.length))}@${domain}`;
}

export const INVALID_TOKEN_MESSAGE =
  "Tautan reset tidak valid atau sudah kedaluwarsa. Silakan minta tautan baru.";

/** Mengecek tautan reset masih berlaku (untuk halaman reset sebelum form diisi). */
export async function verifyResetToken(token) {
  const row = await findValidToken(db, token);
  if (!row) throw httpError(400, INVALID_TOKEN_MESSAGE);
  return { email: maskEmail(row.email) };
}

/** Mengganti kata sandi memakai token reset. */
export async function resetPassword({ token, newPassword }) {
  const password = String(newPassword || "");
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw httpError(400, `Kata sandi baru minimal ${MIN_PASSWORD_LENGTH} karakter`);
  }
  if (password.length > 72) {
    throw httpError(400, "Kata sandi baru maksimal 72 karakter");
  }

  const hash = await bcrypt.hash(password, 10);
  const client = await db.connect();
  let row;
  let changedAt;
  try {
    await client.query("BEGIN");
    row = await findValidToken(client, token, { lock: true });
    if (!row) throw httpError(400, INVALID_TOKEN_MESSAGE);

    const { rows: [updated] } = await client.query(
      `UPDATE users
          SET password_hash = $1, must_change_password = FALSE,
              -- Dibulatkan ke detik agar sebanding dengan JWT "iat" (detik).
              password_changed_at = date_trunc('second', clock_timestamp()),
              updated_at = NOW()
        WHERE user_id = $2
        RETURNING password_changed_at`,
      [hash, row.user_id]
    );
    changedAt = updated.password_changed_at;

    await client.query(
      "UPDATE password_reset_tokens SET used_at = NOW() WHERE user_id = $1 AND used_at IS NULL",
      [row.user_id]
    );
    await client.query(
      `INSERT INTO audit_logs (actor_user_id, action_type, entity_type, entity_id, details)
       VALUES (NULL, 'reset_password', 'user', $1, $2)`,
      [row.user_id, JSON.stringify({ self_action: true, email: row.email, token_id: row.token_id })]
    );
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }

  sendInBackground(row.email, buildPasswordChangedEmail({ name: row.full_name, changedAt }), "kata sandi diubah");
  return { user_id: row.user_id };
}

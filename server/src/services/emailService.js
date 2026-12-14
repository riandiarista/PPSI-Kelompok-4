import nodemailer from "nodemailer";

let customTransporter = null;

/**
 * Mengatur transporter kustom (berguna untuk testing / mock).
 */
export function setTransporter(transporter) {
  customTransporter = transporter;
}

/**
 * Mendapatkan transporter berdasarkan environment variable. Urutan: transporter kustom
 * (testing) -> Apps Script (bila GAS_MAIL_URL & GAS_MAIL_SECRET diisi) -> SMTP.
 * Mengembalikan null jika tidak ada yang terkonfigurasi.
 *
 * Layanan notifikasi memanggil sendEmail(..., mailer || getTransporter()), jadi Apps Script
 * harus dipilih DI SINI; kalau tidak, transporter SMTP ikut terkirim dan Apps Script terlewati.
 */
export function getTransporter() {
  if (customTransporter) return customTransporter;
  if (isAppsScriptConfigured()) return appsScriptTransporter;

  const host = process.env.SMTP_HOST;
  const port = Number(process.env.SMTP_PORT) || 587;
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;

  if (!host || !user) {
    return null;
  }

  return nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    auth: {
      user,
      pass,
    },
  });
}

// ─── Google Apps Script ─────────────────────────────────────────────────────
// Render paket gratis memblokir port SMTP (25/465/587) sejak Sept 2025, jadi di production
// email dikirim lewat web app Google Apps Script (HTTPS, port 443) di akun Gmail pengirim.
// Web app memeriksa GAS_MAIL_SECRET lalu mengirim dengan MailApp.

/** true bila URL web app & kode rahasia Apps Script terisi. */
export function isAppsScriptConfigured() {
  return Boolean(process.env.GAS_MAIL_URL && process.env.GAS_MAIL_SECRET);
}

/** Mengambil nama tampilan dari "Nama <email@x>" (alamat pengirim selalu akun Gmail script). */
export function senderName(from) {
  const match = String(from || "").match(/^\s*"?([^"<]*?)"?\s*</);
  return match?.[1]?.trim() || "";
}

async function sendViaAppsScript({ from, to, subject, text, html }) {
  // Apps Script membalas POST dengan redirect 302; fetch mengikutinya otomatis.
  const res = await fetch(process.env.GAS_MAIL_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      secret: process.env.GAS_MAIL_SECRET,
      to,
      subject,
      text: text || "",
      html: html || "",
      name: senderName(from),
    }),
  });

  const raw = await res.text();
  let body = null;
  try {
    body = JSON.parse(raw);
  } catch {
    // Biasanya halaman HTML (login Google / error) karena akses web app bukan "Anyone".
  }
  if (!res.ok || !body?.ok) {
    const reason = body?.error || `HTTP ${res.status}, balasan bukan JSON (cek akses web app = Anyone)`;
    throw new Error(`Apps Script gagal mengirim email: ${reason}`);
  }
  return { success: true };
}

/** Transporter berantarmuka nodemailer (sendMail) yang mengirim lewat Apps Script. */
const appsScriptTransporter = {
  sendMail: (message) => sendViaAppsScript(message),
};

/**
 * Mengirim email. Urutan: transporter yang di-inject / mock -> Apps Script (bila
 * GAS_MAIL_URL & GAS_MAIL_SECRET diisi) -> SMTP. Jika tidak ada yang terkonfigurasi,
 * mencatat log peringatan dan melewati pengiriman tanpa crash.
 *
 * @param {object} opts
 * @param {string} opts.to      - Alamat email penerima
 * @param {string} opts.subject - Subjek email
 * @param {string} opts.text    - Isi email teks murni
 * @param {string} opts.html    - Isi email HTML
 * @param {object} [mailer]     - Transporter override / mock opsional
 * @returns {Promise<{ success: boolean, skipped?: boolean, messageId?: string }>}
 */
export async function sendEmail({ to, subject, text, html }, mailer = null) {
  const from = process.env.MAIL_FROM || process.env.SMTP_USER || "no-reply@enventory.unp.ac.id";
  const transporter = mailer || getTransporter();

  if (!transporter) {
    console.warn("Konfigurasi email (Apps Script / SMTP) belum lengkap. Pengiriman email dilewati:", {
      to,
      subject,
    });
    return { success: false, skipped: true };
  }

  const info = await transporter.sendMail({
    from,
    to,
    subject,
    text,
    html,
  });

  return { success: true, messageId: info?.messageId };
}

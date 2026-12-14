import nodemailer from "nodemailer";

let customTransporter = null;

export function setTransporter(transporter) {
  customTransporter = transporter;
}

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

export function isAppsScriptConfigured() {
  return Boolean(process.env.GAS_MAIL_URL && process.env.GAS_MAIL_SECRET);
}

export function senderName(from) {
  const match = String(from || "").match(/^\s*"?([^"<]*?)"?\s*</);
  return match?.[1]?.trim() || "";
}

async function sendViaAppsScript({ from, to, subject, text, html }) {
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
  } catch {}
  if (!res.ok || !body?.ok) {
    const reason = body?.error || `HTTP ${res.status}, balasan bukan JSON (cek akses web app = Anyone)`;
    throw new Error(`Apps Script gagal mengirim email: ${reason}`);
  }
  return { success: true };
}

const appsScriptTransporter = {
  sendMail: (message) => sendViaAppsScript(message),
};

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

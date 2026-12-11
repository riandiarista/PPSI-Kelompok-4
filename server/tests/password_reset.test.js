import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import bcrypt from "bcryptjs";
import app from "../src/app.js";
import db from "../src/config/db.js";
import { setTransporter } from "../src/services/emailService.js";
import {
  GENERIC_FORGOT_MESSAGE,
  buildResetPasswordEmail,
  hashResetToken,
  requestPasswordReset,
  resetPasswordRateLimits,
} from "../src/services/passwordResetService.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("template email reset memuat tautan dan masa berlaku", () => {
  const { subject, text, html } = buildResetPasswordEmail({
    name: "Ani <script>",
    resetUrl: "https://app.test/reset-password?token=abc",
    minutes: 60,
  });
  assert.match(subject, /Atur ulang kata sandi/);
  assert.match(text, /https:\/\/app\.test\/reset-password\?token=abc/);
  assert.match(html, /60 menit/);
  assert.ok(!html.includes("<script>"));
});

test("alur lupa kata sandi: minta, verifikasi, reset, sesi lama putus", async (t) => {
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}/api/auth`;
  const post = (path, body, token) =>
    fetch(`${base}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    }).then(async (r) => ({ status: r.status, body: await r.json() }));

  const sent = [];
  setTransporter({ sendMail: async (msg) => { sent.push(msg); return { messageId: String(sent.length) }; } });
  resetPasswordRateLimits();

  const stamp = Date.now();
  const email = `reset.${stamp}@test.local`;
  const googleEmail = `reset.google.${stamp}@test.local`;
  const hash = await bcrypt.hash("lama123", 10);
  const { rows: [user] } = await db.query(
    `INSERT INTO users (role_id, full_name, email, password_hash, registration_status, auth_provider, email_verified, is_active)
     SELECT role_id, 'Pengguna Reset', $1, $2, 'approved', 'local', TRUE, TRUE FROM roles WHERE role_name = 'Peminjam'
     RETURNING user_id`,
    [email, hash]
  );
  const { rows: [googleUser] } = await db.query(
    `INSERT INTO users (role_id, full_name, email, google_id, registration_status, auth_provider, email_verified, is_active)
     SELECT role_id, 'Pengguna Google', $1, $2, 'approved', 'google', TRUE, TRUE FROM roles WHERE role_name = 'Peminjam'
     RETURNING user_id`,
    [googleEmail, `g-${stamp}`]
  );
  const userIds = [user.user_id, googleUser.user_id];

  t.after(async () => {
    setTransporter(null);
    await new Promise((resolve) => server.close(resolve));
    try {
      await db.query("DELETE FROM password_reset_tokens WHERE user_id = ANY($1::int[])", [userIds]);
      await db.query("UPDATE users SET deleted_at = NOW(), is_active = FALSE WHERE user_id = ANY($1::int[])", [userIds]);
    } finally {
      await db.end();
    }
  });

  // Login awal -> token lama
  const login1 = await post("/login", { email, password: "lama123" });
  assert.equal(login1.status, 200);
  const oldToken = login1.body.data.token;

  // Email tidak terdaftar & terdaftar -> pesan sama persis
  const unknown = await post("/forgot-password", { email: `tidak.ada.${stamp}@test.local` });
  const known = await post("/forgot-password", { email: email.toUpperCase() });
  assert.equal(unknown.status, 200);
  assert.equal(known.status, 200);
  assert.equal(unknown.body.message, GENERIC_FORGOT_MESSAGE);
  assert.equal(known.body.message, GENERIC_FORGOT_MESSAGE);

  // Email tidak valid -> 400
  assert.equal((await post("/forgot-password", { email: "bukan-email" })).status, 400);

  // Akun Google menerima email info, bukan tautan reset
  await post("/forgot-password", { email: googleEmail });
  await sleep(50);
  const googleMail = sent.find((m) => m.to === googleEmail);
  assert.ok(googleMail, "email info akun Google terkirim");
  assert.match(googleMail.subject, /Google/);
  const { rows: googleTokens } = await db.query("SELECT 1 FROM password_reset_tokens WHERE user_id = $1", [googleUser.user_id]);
  assert.equal(googleTokens.length, 0);

  // Ambil token dari email reset
  const resetMail = sent.find((m) => m.to === email);
  assert.ok(resetMail, "email reset terkirim");
  const token = decodeURIComponent(resetMail.text.match(/token=([A-Za-z0-9_%-]+)/)[1]);
  const { rows: [stored] } = await db.query("SELECT token_hash FROM password_reset_tokens WHERE user_id = $1 AND used_at IS NULL", [user.user_id]);
  assert.equal(stored.token_hash, hashResetToken(token), "yang disimpan hanya hash token");

  // Verifikasi tautan
  const verify = await post("/reset-password/verify", { token });
  assert.equal(verify.status, 200);
  assert.match(verify.body.data.email, /^re\*+@test\.local$/);
  assert.equal((await post("/reset-password/verify", { token: "salah" })).status, 400);

  // Validasi kata sandi
  assert.equal((await post("/reset-password", { token, new_password: "123" })).status, 400);

  // Jeda agar iat token lama berada di detik sebelum password_changed_at
  await sleep(1100);
  const reset = await post("/reset-password", { token, new_password: "baru456" });
  assert.equal(reset.status, 200);

  // Token sekali pakai
  assert.equal((await post("/reset-password", { token, new_password: "lagi789" })).status, 400);

  // Sesi lama putus
  const me = await fetch(`${base}/me`, { headers: { Authorization: `Bearer ${oldToken}` } });
  assert.equal(me.status, 401);

  // Kata sandi lama ditolak, baru diterima, dan token baru berlaku
  assert.equal((await post("/login", { email, password: "lama123" })).status, 401);
  const login2 = await post("/login", { email, password: "baru456" });
  assert.equal(login2.status, 200);
  const me2 = await fetch(`${base}/me`, { headers: { Authorization: `Bearer ${login2.body.data.token}` } });
  assert.equal(me2.status, 200);

  // Email pemberitahuan kata sandi diubah
  await sleep(50);
  assert.ok(sent.some((m) => m.to === email && /telah diubah/.test(m.subject)));

  // Batas per akun: maksimal 3 permintaan dalam 15 menit
  await requestPasswordReset({ email });
  await requestPasswordReset({ email });
  const limited = await requestPasswordReset({ email });
  assert.equal(limited.reason, "rate_limited");
});

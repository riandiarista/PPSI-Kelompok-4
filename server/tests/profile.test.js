import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import path from "path";
import bcrypt from "bcryptjs";
import app from "../src/app.js";
import db from "../src/config/db.js";
import { avatarUploadDir } from "../src/middleware/upload.js";

let server;
let baseUrl;
const createdUserIds = [];
const createdFiles = [];

before(async () => {
  await new Promise((resolve) => {
    server = app.listen(0, "127.0.0.1", resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  try {
    for (const filePath of createdFiles) {
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
    }
    if (createdUserIds.length > 0) {
      await db.query(
        "UPDATE users SET deleted_at = NOW(), is_active = FALSE WHERE user_id = ANY($1::int[])",
        [createdUserIds]
      );
    }
  } finally {
    if (server) {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    }
    await db.end();
  }
});

async function createTestUser(roleName, password = "password123") {
  const email = `profile.test.${roleName.toLowerCase()}.${Date.now()}.${Math.round(Math.random() * 1e5)}@test.local`;
  const hash = await bcrypt.hash(password, 10);
  const { rows } = await db.query(
    `INSERT INTO users (role_id, full_name, email, password_hash, registration_status, auth_provider, email_verified, is_active)
     SELECT role_id, $1, $2, $3, 'approved', 'local', TRUE, TRUE
       FROM roles WHERE role_name = $4
     RETURNING user_id, full_name, email`,
    [`Test ${roleName}`, email, hash, roleName]
  );
  const user = rows[0];
  createdUserIds.push(user.user_id);

  const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const loginData = await loginRes.json();
  return { ...user, role: roleName, token: loginData.data.token };
}

test("Tanpa login ditolak 401 pada semua endpoint /api/profile", async () => {
  const getRes = await fetch(`${baseUrl}/api/profile`);
  assert.equal(getRes.status, 401);

  const putRes = await fetch(`${baseUrl}/api/profile`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ full_name: "Anonim" }),
  });
  assert.equal(putRes.status, 401);

  const pwdRes = await fetch(`${baseUrl}/api/profile/password`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ old_password: "123", new_password: "passwordbaru" }),
  });
  assert.equal(pwdRes.status, 401);
});

test("Ketiga role (Peminjam, Tendik, Kadep) dapat melihat dan mengubah profilnya sendiri", async () => {
  for (const role of ["Peminjam", "Tendik", "Kadep"]) {
    const user = await createTestUser(role);

    // 1. GET /api/profile
    const getRes = await fetch(`${baseUrl}/api/profile`, {
      headers: { Authorization: `Bearer ${user.token}` },
    });
    assert.equal(getRes.status, 200);
    const getData = await getRes.json();
    assert.equal(getData.success, true);
    assert.equal(getData.data.user.user_id, user.user_id);
    assert.equal(getData.data.user.email, user.email);
    assert.equal(getData.data.user.role, role);
    assert.equal(getData.data.user.has_password, true);
    assert.equal(getData.data.user.password_hash, undefined);

    // 2. PUT /api/profile mengubah nama lengkap
    const updatedName = `Nama Baru ${role}`;
    const putRes = await fetch(`${baseUrl}/api/profile`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${user.token}`,
      },
      body: JSON.stringify({ full_name: updatedName }),
    });
    assert.equal(putRes.status, 200);
    const putData = await putRes.json();
    assert.equal(putData.data.user.full_name, updatedName);
    assert.equal(putData.data.user.email, user.email);
    assert.equal(putData.data.user.role, role);

    // 3. Verifikasi data di PostgreSQL dan /api/auth/me langsung sinkron
    const meRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${user.token}` },
    });
    const meData = await meRes.json();
    assert.equal(meData.data.user.full_name, updatedName);
  }
});

test("Upload, ganti, akses file statis, dan hapus foto profil berfungsi", async () => {
  const user = await createTestUser("Peminjam");

  // PNG 1x1 valid
  const pngBytes = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64"
  );
  const form = new FormData();
  form.append("full_name", "Peminjam Dengan Foto");
  form.append("avatar", new Blob([pngBytes], { type: "image/png" }), "avatar.png");

  const uploadRes = await fetch(`${baseUrl}/api/profile`, {
    method: "PUT",
    headers: { Authorization: `Bearer ${user.token}` },
    body: form,
  });
  assert.equal(uploadRes.status, 200);
  const uploadData = await uploadRes.json();
  const avatarUrl = uploadData.data.user.avatar_url;
  assert.ok(avatarUrl && avatarUrl.startsWith("/api/uploads/avatars/"), "avatar_url harus tersimpan");
  const filename = path.basename(avatarUrl);
  const savedFilePath = path.join(avatarUploadDir, filename);
  createdFiles.push(savedFilePath);
  assert.equal(fs.existsSync(savedFilePath), true, "File avatar harus ada di disk");

  // File dapat diakses via static URL
  const staticRes = await fetch(`${baseUrl}${avatarUrl}`);
  assert.equal(staticRes.status, 200);

  // Update nama saja tidak menghapus foto profil yang sudah ada
  const nameOnlyRes = await fetch(`${baseUrl}/api/profile`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${user.token}`,
    },
    body: JSON.stringify({ full_name: "Peminjam Tetap Ada Foto" }),
  });
  assert.equal(nameOnlyRes.status, 200);
  const nameOnlyData = await nameOnlyRes.json();
  assert.equal(nameOnlyData.data.user.avatar_url, avatarUrl);

  // Hapus foto profil
  const removeRes = await fetch(`${baseUrl}/api/profile`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${user.token}`,
    },
    body: JSON.stringify({ full_name: "Peminjam Tanpa Foto", remove_avatar: true }),
  });
  assert.equal(removeRes.status, 200);
  const removeData = await removeRes.json();
  assert.equal(removeData.data.user.avatar_url, null);
});

test("Email, role, dan user_id lain tidak dapat diubah (proteksi read-only & IDOR)", async () => {
  const peminjam = await createTestUser("Peminjam");
  const tendik = await createTestUser("Tendik");

  // Coba ubah email
  const emailRes = await fetch(`${baseUrl}/api/profile`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${peminjam.token}`,
    },
    body: JSON.stringify({ full_name: "Coba Hack", email: "hacked@evil.test" }),
  });
  assert.equal(emailRes.status, 400);

  // Coba ubah role
  const roleRes = await fetch(`${baseUrl}/api/profile`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${peminjam.token}`,
    },
    body: JSON.stringify({ full_name: "Coba Hack", role: "Tendik" }),
  });
  assert.equal(roleRes.status, 400);

  // Coba ubah profil user lain via user_id di body
  const idorRes = await fetch(`${baseUrl}/api/profile`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${peminjam.token}`,
    },
    body: JSON.stringify({ user_id: tendik.user_id, full_name: "Diubah Orang Lain" }),
  });
  assert.equal(idorRes.status, 403);

  // Pastikan profil Tendik tidak tersentuh
  const tendikCheck = await fetch(`${baseUrl}/api/profile`, {
    headers: { Authorization: `Bearer ${tendik.token}` },
  });
  const tendikData = await tendikCheck.json();
  assert.equal(tendikData.data.user.full_name, tendik.full_name);
});

test("Ganti kata sandi memvalidasi kata sandi lama dan baru dengan benar", async () => {
  const user = await createTestUser("Kadep", "sandiLama123");

  // Salah kata sandi lama
  const wrongOld = await fetch(`${baseUrl}/api/profile/password`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${user.token}`,
    },
    body: JSON.stringify({
      old_password: "salah",
      new_password: "sandiBaru123",
      confirm_password: "sandiBaru123",
    }),
  });
  assert.equal(wrongOld.status, 400);

  // Kata sandi baru terlalu pendek
  const shortNew = await fetch(`${baseUrl}/api/profile/password`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${user.token}`,
    },
    body: JSON.stringify({
      old_password: "sandiLama123",
      new_password: "123",
      confirm_password: "123",
    }),
  });
  assert.equal(shortNew.status, 400);

  // Konfirmasi tidak cocok
  const mismatch = await fetch(`${baseUrl}/api/profile/password`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${user.token}`,
    },
    body: JSON.stringify({
      old_password: "sandiLama123",
      new_password: "sandiBaru123",
      confirm_password: "beda",
    }),
  });
  assert.equal(mismatch.status, 400);

  // Berhasil ganti kata sandi
  const successRes = await fetch(`${baseUrl}/api/profile/password`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${user.token}`,
    },
    body: JSON.stringify({
      old_password: "sandiLama123",
      new_password: "sandiBaru123",
      confirm_password: "sandiBaru123",
    }),
  });
  assert.equal(successRes.status, 200);

  // Login dengan sandi lama ditolak, dengan sandi baru berhasil
  const oldLogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: user.email, password: "sandiLama123" }),
  });
  assert.equal(oldLogin.status, 401);

  const newLogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: user.email, password: "sandiBaru123" }),
  });
  assert.equal(newLogin.status, 200);
});

test("Unggah file selain gambar ditolak 400 dan audit log perubahan profil tercatat", async () => {
  const user = await createTestUser("Tendik");

  const badForm = new FormData();
  badForm.append("full_name", "Tendik Uji File");
  badForm.append("avatar", new Blob(["bukan gambar"], { type: "text/plain" }), "dokumen.txt");

  const badUploadRes = await fetch(`${baseUrl}/api/profile`, {
    method: "PUT",
    headers: { Authorization: `Bearer ${user.token}` },
    body: badForm,
  });
  assert.equal(badUploadRes.status, 400);

  // Ubah nama valid dan cek audit log tercatat
  const okRes = await fetch(`${baseUrl}/api/profile`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${user.token}`,
    },
    body: JSON.stringify({ full_name: "Tendik Terverifikasi" }),
  });
  assert.equal(okRes.status, 200);

  const { rows: logs } = await db.query(
    `SELECT action_type, entity_type, entity_id FROM audit_logs
      WHERE entity_type = 'user' AND entity_id = $1 AND action_type = 'update_profile'
        AND details->>'self_action' = 'true'`,
    [user.user_id]
  );
  assert.ok(logs.length >= 1, "Audit log update_profile harus tercatat");
});

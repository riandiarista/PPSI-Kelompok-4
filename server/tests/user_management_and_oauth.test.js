import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import app from "../src/app.js";
import db from "../src/config/db.js";
import jwt from "jsonwebtoken";
import { JWT_SECRET } from "../src/config/jwt.js";

let server;
let baseUrl;

before(async () => {
  await new Promise((resolve) => {
    server = app.listen(0, "127.0.0.1", resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await db.end();
});

// Helper untuk HTTP request
async function req(path, options = {}) {
  const headers = { "Content-Type": "application/json", ...(options.headers || {}) };
  const res = await fetch(`${baseUrl}${path}`, {
    method: options.method || "GET",
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await res.json().catch(() => null);
  return { status: res.status, ok: res.ok, data };
}

// Helper untuk token login
async function getAuthToken(email, password = "password123") {
  const res = await req("/api/auth/login", {
    method: "POST",
    body: { email, password },
  });
  return res.data?.data?.token;
}

test("Skenario A: Tendik membuat akun pengguna langsung", async () => {
  const tendikToken = await getAuthToken("tendik@demo.test");
  assert.ok(tendikToken, "Tendik login harus sukses");

  const newEmail = `user.test.${Date.now()}@test.test`;
  const createRes = await req("/api/admin/users", {
    method: "POST",
    headers: { Authorization: `Bearer ${tendikToken}` },
    body: {
      full_name: "Mahasiswa Baru Langsung",
      email: newEmail,
      password: "passwordAman123",
      role: "Peminjam",
    },
  });

  assert.equal(createRes.status, 201, "Pembuatan akun harus sukses (201)");
  assert.equal(createRes.data.success, true);
  assert.equal(createRes.data.data.email, newEmail);
  assert.equal(createRes.data.data.registration_status, "approved");
  assert.equal(createRes.data.data.is_active, true);

  // Akun langsung dapat digunakan untuk login
  const loginRes = await req("/api/auth/login", {
    method: "POST",
    body: { email: newEmail, password: "passwordAman123" },
  });

  assert.equal(loginRes.status, 200, "Akun baru harus bisa langsung login");
  assert.ok(loginRes.data.data.token);
  assert.equal(loginRes.data.data.user.role, "Peminjam");
});

test("Skenario B: Peminjam mendaftar menggunakan Google (status Pending)", async () => {
  const googleEmail = `google.mhs.${Date.now()}@student.unp.ac.id`;
  const googleSub = `sub_google_${Date.now()}`;

  // Gunakan dev-mock credential yang didukung di lingkungan dev
  const mockPayload = Buffer.from(
    JSON.stringify({
      sub: googleSub,
      email: googleEmail,
      name: "Budi Google Student",
      picture: "https://example.com/avatar.jpg",
    })
  ).toString("base64");

  const regRes = await req("/api/auth/google", {
    method: "POST",
    body: { credential: `dev-mock:${mockPayload}` },
  });

  assert.equal(regRes.status, 201, "Pendaftaran baru Google harus menghasilkan 201");
  assert.equal(regRes.data.data.registration_status, "pending");
  assert.equal(regRes.data.data.user.role, "Peminjam");
  assert.equal(regRes.data.data.profile_incomplete, true, "Akun baru wajib melengkapi profil");
  assert.ok(regRes.data.data.profile_token);
  const userId = regRes.data.data.user.user_id;

  // Selama profil belum lengkap, akun tidak muncul di Kelola Akun Tendik
  const tendikToken = await getAuthToken("tendik@demo.test");
  const listBefore = await req(`/api/admin/users?search=${encodeURIComponent(googleEmail)}`, {
    headers: { Authorization: `Bearer ${tendikToken}` },
  });
  assert.equal(listBefore.data.data.some((u) => u.user_id === userId), false);

  // Token profil tidak boleh dipakai sebagai token login
  const misuse = await req("/api/auth/me", {
    headers: { Authorization: `Bearer ${regRes.data.data.profile_token}` },
  });
  assert.equal(misuse.status, 401);

  // Lengkapi profil
  const completeRes = await req("/api/auth/complete-profile", {
    method: "POST",
    body: {
      profile_token: regRes.data.data.profile_token,
      full_name: "Budi Google Student",
      nim: "21000001",
      jurusan: "Pendidikan Bahasa Inggris",
    },
  });
  assert.equal(completeRes.status, 200);

  const listAfter = await req(`/api/admin/users?search=${encodeURIComponent(googleEmail)}`, {
    headers: { Authorization: `Bearer ${tendikToken}` },
  });
  assert.equal(listAfter.data.data.some((u) => u.user_id === userId), true);

  // Saat mencoba login ulang sebelum disetujui, harus ditolak dengan status Pending
  const retryRes = await req("/api/auth/google", {
    method: "POST",
    body: { credential: `dev-mock:${mockPayload}` },
  });

  assert.equal(retryRes.status, 403, "Login akun pending harus ditolak 403");
  assert.match(retryRes.data.message, /menunggu persetujuan/i);
});

test("Skenario C: Tendik menyetujui pendaftaran Google (Accept)", async () => {
  const tendikToken = await getAuthToken("tendik@demo.test");
  const googleEmail = `google.acc.${Date.now()}@student.unp.ac.id`;
  const googleSub = `sub_google_acc_${Date.now()}`;

  const mockPayload = Buffer.from(
    JSON.stringify({
      sub: googleSub,
      email: googleEmail,
      name: "Ahmad Calon Peminjam",
    })
  ).toString("base64");

  // 1. Mendaftar via Google
  const regRes = await req("/api/auth/google", {
    method: "POST",
    body: { credential: `dev-mock:${mockPayload}` },
  });
  const userId = regRes.data.data.user.user_id;

  // Profil belum lengkap -> belum bisa disetujui
  const earlyApprove = await req(`/api/admin/users/${userId}/accept`, {
    method: "POST",
    headers: { Authorization: `Bearer ${tendikToken}` },
  });
  assert.equal(earlyApprove.status, 400);

  await req("/api/auth/complete-profile", {
    method: "POST",
    body: {
      profile_token: regRes.data.data.profile_token,
      full_name: "Ahmad Calon Peminjam",
      nim: "21000002",
      jurusan: "Pendidikan Bahasa Inggris",
    },
  });

  // 2. Tendik menyetujui (Accept)
  const approveRes = await req(`/api/admin/users/${userId}/accept`, {
    method: "POST",
    headers: { Authorization: `Bearer ${tendikToken}` },
  });

  assert.equal(approveRes.status, 200, "Approval akun harus berhasil 200");
  assert.equal(approveRes.data.data.registration_status, "approved");
  assert.ok(approveRes.data.data.approved_at);
  assert.ok(approveRes.data.data.approved_by);

  // 3. Peminjam login kembali dengan Google -> sekarang berhasil masuk
  const loginRes = await req("/api/auth/google", {
    method: "POST",
    body: { credential: `dev-mock:${mockPayload}` },
  });

  assert.equal(loginRes.status, 200, "Akun yang sudah disetujui harus berhasil login 200");
  assert.ok(loginRes.data.data.token, "Harus mengembalikan token JWT");
  assert.equal(loginRes.data.data.user.role, "Peminjam");
});

test("Skenario D: Tendik menolak pendaftaran Google (Decline)", async () => {
  const tendikToken = await getAuthToken("tendik@demo.test");
  const googleEmail = `google.dec.${Date.now()}@student.unp.ac.id`;
  const googleSub = `sub_google_dec_${Date.now()}`;

  const mockPayload = Buffer.from(
    JSON.stringify({
      sub: googleSub,
      email: googleEmail,
      name: "Ditolak Karena Bukan Mahasiswa UNP",
    })
  ).toString("base64");

  // 1. Mendaftar via Google
  const regRes = await req("/api/auth/google", {
    method: "POST",
    body: { credential: `dev-mock:${mockPayload}` },
  });
  const userId = regRes.data.data.user.user_id;

  // 2. Tendik menolak (Decline) dengan alasan
  const declineRes = await req(`/api/admin/users/${userId}/decline`, {
    method: "POST",
    headers: { Authorization: `Bearer ${tendikToken}` },
    body: { reason: "Bukan mahasiswa Departemen Bahasa Inggris" },
  });

  assert.equal(declineRes.status, 200, "Penolakan pendaftaran harus 200");
  assert.equal(declineRes.data.data.registration_status, "rejected");
  assert.equal(declineRes.data.data.rejection_reason, "Bukan mahasiswa Departemen Bahasa Inggris");
  assert.ok(declineRes.data.data.rejected_at);

  // 3. Coba login kembali -> harus ditolak dan menyampaikan alasan
  const retryRes = await req("/api/auth/google", {
    method: "POST",
    body: { credential: `dev-mock:${mockPayload}` },
  });

  assert.equal(retryRes.status, 403, "Login akun rejected harus ditolak 403");
  assert.match(retryRes.data.message, /ditolak/i);
});

test("Skenario E: Keamanan dan Hak Akses", async () => {
  const peminjamToken = await getAuthToken("peminjam@demo.test");
  const tendikToken = await getAuthToken("tendik@demo.test");

  // 1. Peminjam mencoba mengakses endpoint admin pengguna -> harus 403
  const forbiddenRes = await req("/api/admin/users", {
    headers: { Authorization: `Bearer ${peminjamToken}` },
  });
  assert.equal(forbiddenRes.status, 403, "Peminjam tidak boleh mengakses Kelola Akun");

  // 2. Coba mendaftarkan email yang sudah ada dengan Google -> harus 409
  const dupEmail = "peminjam@demo.test";
  const dupPayload = Buffer.from(
    JSON.stringify({
      sub: `different_sub_${Date.now()}`,
      email: dupEmail,
      name: "Imposter",
    })
  ).toString("base64");

  const dupRes = await req("/api/auth/google", {
    method: "POST",
    body: { credential: `dev-mock:${dupPayload}` },
  });
  assert.equal(dupRes.status, 409, "Pendaftaran duplikat harus menghasilkan conflict 409");

  // 3. Coba approve akun yang sudah berstatus rejected atau approved -> harus 400
  const invalidApproveRes = await req("/api/admin/users/1/accept", {
    method: "POST",
    headers: { Authorization: `Bearer ${tendikToken}` },
  });
  assert.equal(invalidApproveRes.status, 400, "Menyetujui akun non-pending harus ditolak 400");

  // 4. Token Google tidak valid / kosong -> harus 400/401
  const badTokenRes = await req("/api/auth/google", {
    method: "POST",
    body: { credential: "invalid-token" },
  });
  assert.equal(badTokenRes.status, 401, "Token tidak valid harus ditolak 401");
});

test("Skenario F: Hapus Akun Pengguna oleh Tendik (UC-11)", async () => {
  const peminjamToken = await getAuthToken("peminjam@demo.test");
  const tendikToken = await getAuthToken("tendik@demo.test");

  // 1. Buat user dummy baru untuk pengujian hapus
  const testEmail = `delete.user.${Date.now()}@test.test`;
  const createRes = await req("/api/admin/users", {
    method: "POST",
    headers: { Authorization: `Bearer ${tendikToken}` },
    body: {
      full_name: "User Untuk Dihapus",
      email: testEmail,
      password: "passwordAman123",
      role: "Peminjam",
    },
  });
  assert.equal(createRes.status, 201, "User uji berhasil dibuat");
  const targetUserId = createRes.data.data.user_id;

  // 2. Non-Tendik (Peminjam) mencoba menghapus -> 403 Forbidden
  const forbiddenDel = await req(`/api/admin/users/${targetUserId}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${peminjamToken}` },
  });
  assert.equal(forbiddenDel.status, 403, "Peminjam tidak boleh menghapus akun");

  // 3. Tendik mencoba menghapus akunnya sendiri -> 400 Bad Request
  // Dapatkan user_id tendik
  const myProfileRes = await req("/api/auth/me", {
    headers: { Authorization: `Bearer ${tendikToken}` },
  });
  const myUserId = myProfileRes.data?.data?.user?.user_id || 2;
  const selfDelRes = await req(`/api/admin/users/${myUserId}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${tendikToken}` },
  });
  assert.equal(selfDelRes.status, 400, "Tendik tidak boleh menghapus akun sendiri");
  assert.match(selfDelRes.data.message, /sendiri/i);

  // 4. Simulasi validasi peminjaman aktif:
  // Hubungkan loan request pending ke target user
  const { rows: itemRows } = await db.query("SELECT item_id FROM items LIMIT 1");
  const itemId = itemRows[0]?.item_id || 1;
  const now = new Date();
  const start = new Date(now.getTime() + 86400000);
  const end = new Date(now.getTime() + 172800000);

  const { rows: loanRows } = await db.query(
    `INSERT INTO loan_requests (borrower_id, item_id, purpose, planned_start_at, planned_end_at, request_status)
     VALUES ($1, $2, 'Uji pinjam aktif', $3, $4, 'pending')
     RETURNING request_id`,
    [targetUserId, itemId, start, end]
  );
  const activeLoanRequestId = loanRows[0].request_id;

  // Coba hapus akun saat masih memiliki peminjaman aktif -> harus ditolak 400
  const activeLoanDelRes = await req(`/api/admin/users/${targetUserId}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${tendikToken}` },
  });
  assert.equal(activeLoanDelRes.status, 400, "User dengan peminjaman aktif tidak boleh dihapus");
  assert.match(activeLoanDelRes.data.message, /aktif|belum dikembalikan/i);

  // Ubah status loan request menjadi 'completed' (transaksi selesai)
  await db.query(
    "UPDATE loan_requests SET request_status = 'completed' WHERE request_id = $1",
    [activeLoanRequestId]
  );

  // 5. Hapus akun yang sudah punya riwayat peminjaman -> tidak dihapus, tapi dinonaktifkan
  const successDelRes = await req(`/api/admin/users/${targetUserId}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${tendikToken}` },
  });
  assert.equal(successDelRes.status, 200, "Permintaan hapus harus sukses 200");
  assert.equal(successDelRes.data.success, true);
  assert.equal(successDelRes.data.data.method, "deactivated");
  assert.match(successDelRes.data.message, /dinonaktifkan/i);

  // 6. Verifikasi integritas:
  // - Data riwayat peminjaman tetap ada di database
  const { rows: verifyLoan } = await db.query(
    "SELECT request_id, borrower_id FROM loan_requests WHERE request_id = $1",
    [activeLoanRequestId]
  );
  assert.equal(verifyLoan.length, 1, "Histori transaksi tetap utuh");

  // - Akun tetap tampil di daftar dengan status nonaktif
  const userListRes = await req("/api/admin/users", {
    headers: { Authorization: `Bearer ${tendikToken}` },
  });
  const listed = userListRes.data?.data?.find((u) => u.user_id === targetUserId);
  assert.ok(listed, "Akun yang dinonaktifkan tetap tampil di daftar");
  assert.equal(listed.is_active, false);

  // - Akun nonaktif tidak dapat login
  const loginDelRes = await req("/api/auth/login", {
    method: "POST",
    body: { email: testEmail, password: "passwordAman123" },
  });
  assert.equal(loginDelRes.status, 403, "Akun nonaktif tidak boleh bisa login");

  // - Menghapus lagi akun yang sudah nonaktif -> 409
  const againRes = await req(`/api/admin/users/${targetUserId}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${tendikToken}` },
  });
  assert.equal(againRes.status, 409);

  // Bersihkan data uji
  await db.query("DELETE FROM loan_requests WHERE request_id = $1", [activeLoanRequestId]);

  // 7. Pengujian hard-delete untuk akun tanpa riwayat sama sekali
  const cleanEmail = `clean.del.${Date.now()}@test.test`;
  const cleanUserRes = await req("/api/admin/users", {
    method: "POST",
    headers: { Authorization: `Bearer ${tendikToken}` },
    body: {
      full_name: "Clean User No History",
      email: cleanEmail,
      password: "passwordAman123",
      role: "Peminjam",
    },
  });
  const cleanUserId = cleanUserRes.data.data.user_id;

  // Hapus via alias rute DELETE /api/users/:id
  const aliasDelRes = await req(`/api/users/${cleanUserId}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${tendikToken}` },
  });
  assert.equal(aliasDelRes.status, 200, "Penghapusan lewat alias /api/users/:id harus sukses 200");
  assert.equal(aliasDelRes.data.data.method, "hard_delete");

  // 8. Akun yang sudah login & mengubah profil, tapi belum pernah meminjam -> tetap hard delete
  const selfEmail = `self.act.${Date.now()}@test.test`;
  const selfUserRes = await req("/api/admin/users", {
    method: "POST",
    headers: { Authorization: `Bearer ${tendikToken}` },
    body: { full_name: "User Ubah Profil", email: selfEmail, password: "passwordAman123", role: "Peminjam" },
  });
  const selfUserId = selfUserRes.data.data.user_id;
  const selfToken = await getAuthToken(selfEmail, "passwordAman123");
  const profileRes = await req("/api/profile", {
    method: "PUT",
    headers: { Authorization: `Bearer ${selfToken}` },
    body: { full_name: "User Ubah Profil 2", nim: "123", jurusan: "Uji" },
  });
  assert.equal(profileRes.status, 200);

  const selfDel = await req(`/api/admin/users/${selfUserId}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${tendikToken}` },
  });
  assert.equal(selfDel.status, 200);
  assert.equal(selfDel.data.data.method, "hard_delete");
});



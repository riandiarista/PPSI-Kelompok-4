// Pengaturan role akun (#47) dan freeze / penonaktifan sementara akun (#48)
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import app from "../src/app.js";
import db from "../src/config/db.js";
import { parseFreezeInput } from "../src/services/accountFreeze.js";

let server;
let baseUrl;
let tendikToken;

before(async () => {
  await new Promise((resolve) => {
    server = app.listen(0, "127.0.0.1", resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  tendikToken = await login("tendik@demo.test", "password123");
  assert.ok(tendikToken, "Tendik demo harus bisa login");
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await db.end();
});

async function req(path, { method = "GET", token, body } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: await res.json().catch(() => null) };
}

async function login(email, password) {
  const res = await req("/api/auth/login", { method: "POST", body: { email, password } });
  return res.data?.data?.token;
}

let counter = 0;
async function createUser(role = "Peminjam") {
  const email = `rolefreeze.${Date.now()}.${counter++}@test.test`;
  const res = await req("/api/admin/users", {
    method: "POST",
    token: tendikToken,
    body: { full_name: "Akun Uji Role Freeze", email, password: "passwordAman123", role },
  });
  assert.equal(res.status, 201);
  return { id: res.data.data.user_id, email, password: "passwordAman123" };
}

const inDays = (days) => new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();

// ---------- #47 Pengaturan role ----------

test("#47 Tendik mengubah role Peminjam menjadi Tendik dan berlaku seketika", async () => {
  const user = await createUser("Peminjam");
  const userToken = await login(user.email, user.password);

  const before = await req("/api/admin/users", { token: userToken });
  assert.equal(before.status, 403, "Peminjam belum boleh membuka Kelola Akun");

  const res = await req(`/api/admin/users/${user.id}/role`, {
    method: "PATCH",
    token: tendikToken,
    body: { role: "Tendik" },
  });
  assert.equal(res.status, 200);
  assert.equal(res.data.data.role, "Tendik");

  // Token lama langsung mengikuti role baru karena authenticate membaca role dari database
  const afterChange = await req("/api/admin/users", { token: userToken });
  assert.equal(afterChange.status, 200, "Setelah jadi Tendik, akses Kelola Akun harus terbuka");

  const { rows } = await db.query(
    "SELECT details FROM audit_logs WHERE action_type = 'change_user_role' AND entity_id = $1",
    [user.id]
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].details.from_role, "Peminjam");
  assert.equal(rows[0].details.to_role, "Tendik");
});

test("#47 Validasi ubah role", async () => {
  const user = await createUser("Peminjam");
  const me = await req("/api/auth/me", { token: tendikToken });

  const same = await req(`/api/admin/users/${user.id}/role`, {
    method: "PATCH", token: tendikToken, body: { role: "Peminjam" },
  });
  assert.equal(same.status, 400, "Role sama harus ditolak");

  const unknown = await req(`/api/admin/users/${user.id}/role`, {
    method: "PATCH", token: tendikToken, body: { role: "Superadmin" },
  });
  assert.equal(unknown.status, 400, "Role tidak terdaftar harus ditolak");

  const self = await req(`/api/admin/users/${me.data.data.user.user_id}/role`, {
    method: "PATCH", token: tendikToken, body: { role: "Peminjam" },
  });
  assert.equal(self.status, 400, "Tendik tidak boleh mengubah role sendiri");

  const peminjamToken = await login(user.email, user.password);
  const forbidden = await req(`/api/admin/users/${user.id}/role`, {
    method: "PATCH", token: peminjamToken, body: { role: "Tendik" },
  });
  assert.equal(forbidden.status, 403, "Non-Tendik tidak boleh mengubah role");

  const missing = await req(`/api/admin/users/99999999/role`, {
    method: "PATCH", token: tendikToken, body: { role: "Tendik" },
  });
  assert.equal(missing.status, 404);
});

test("#47 Peminjam dengan pengajuan berjalan tidak bisa diubah role-nya", async () => {
  const user = await createUser("Peminjam");
  const { rows: items } = await db.query("SELECT item_id FROM items ORDER BY item_id LIMIT 1");
  assert.ok(items.length > 0, "Butuh minimal satu barang di database (jalankan seed:dev)");

  const { rows } = await db.query(
    `INSERT INTO loan_requests (borrower_id, item_id, purpose, request_status, planned_start_at, planned_end_at)
     VALUES ($1, $2, 'Uji ubah role', 'pending', NOW() + INTERVAL '1 day', NOW() + INTERVAL '2 days')
     RETURNING request_id`,
    [user.id, items[0].item_id]
  );

  const res = await req(`/api/admin/users/${user.id}/role`, {
    method: "PATCH", token: tendikToken, body: { role: "Tendik" },
  });
  assert.equal(res.status, 400);
  assert.match(res.data.message, /belum selesai/);

  await db.query("DELETE FROM loan_requests WHERE request_id = $1", [rows[0].request_id]);
});

test("#47 Tendik menetapkan role saat menyetujui pendaftaran Google", async () => {
  const stamp = `${Date.now()}${counter++}`;
  const mock = Buffer.from(
    JSON.stringify({ sub: `sub_role_${stamp}`, email: `google.role.${stamp}@unp.ac.id`, name: "Staf Baru" })
  ).toString("base64");

  const reg = await req("/api/auth/google", { method: "POST", body: { credential: `dev-mock:${mock}` } });
  assert.equal(reg.status, 201);
  const userId = reg.data.data.user.user_id;

  // Role pendaftar pending tidak boleh diubah lewat endpoint ubah role
  const early = await req(`/api/admin/users/${userId}/role`, {
    method: "PATCH", token: tendikToken, body: { role: "Kadep" },
  });
  assert.equal(early.status, 400);

  // Pendaftar wajib melengkapi profil sebelum dapat disetujui
  const complete = await req("/api/auth/complete-profile", {
    method: "POST",
    body: { profile_token: reg.data.data.profile_token, full_name: "Staf Baru", nim: "000", jurusan: "Staf" },
  });
  assert.equal(complete.status, 200);

  const accept = await req(`/api/admin/users/${userId}/accept`, {
    method: "POST", token: tendikToken, body: { role: "Kadep" },
  });
  assert.equal(accept.status, 200);
  assert.equal(accept.data.data.role, "Kadep");

  const loginRes = await req("/api/auth/google", { method: "POST", body: { credential: `dev-mock:${mock}` } });
  assert.equal(loginRes.status, 200);
  assert.equal(loginRes.data.data.user.role, "Kadep");
});

// ---------- #48 Freeze sementara ----------

test("#48 parseFreezeInput memvalidasi tanggal dan alasan", () => {
  const now = new Date("2026-12-01T00:00:00Z");
  assert.match(parseFreezeInput({ reason: "Alasan valid" }, now).error, /wajib/);
  assert.match(parseFreezeInput({ until: "bukan tanggal", reason: "Alasan valid" }, now).error, /tidak valid/);
  assert.match(parseFreezeInput({ until: "2026-11-30T00:00:00Z", reason: "Alasan valid" }, now).error, /masa depan/);
  assert.match(parseFreezeInput({ until: "2028-01-01T00:00:00Z", reason: "Alasan valid" }, now).error, /365 hari/);
  assert.match(parseFreezeInput({ until: "2026-12-08T00:00:00Z", reason: "abc" }, now).error, /Alasan/);

  const ok = parseFreezeInput({ until: "2026-12-08T00:00:00Z", reason: "  Terlambat kembali  " }, now);
  assert.equal(ok.error, undefined);
  assert.equal(ok.reason, "Terlambat kembali");
});

test("#48 Akun dibekukan tidak bisa login, sesi lama terputus, lalu bisa dicabut", async () => {
  const user = await createUser("Peminjam");
  const oldToken = await login(user.email, user.password);
  assert.ok(oldToken);

  const freeze = await req(`/api/admin/users/${user.id}/freeze`, {
    method: "POST",
    token: tendikToken,
    body: { until: inDays(7), reason: "Terlambat mengembalikan barang" },
  });
  assert.equal(freeze.status, 200);
  assert.equal(freeze.data.data.is_frozen, true);

  const me = await req("/api/auth/me", { token: oldToken });
  assert.equal(me.status, 403, "Token yang sudah ada harus ikut diblokir");
  assert.equal(me.data.data.account_status, "frozen");

  const loginRes = await req("/api/auth/login", {
    method: "POST", body: { email: user.email, password: user.password },
  });
  assert.equal(loginRes.status, 403);
  assert.match(loginRes.data.message, /dibekukan sementara/);
  assert.match(loginRes.data.message, /Terlambat mengembalikan barang/);

  // Tampil di daftar Tendik dengan filter dibekukan
  const list = await req("/api/admin/users?frozen=true", { token: tendikToken });
  assert.ok(list.data.data.some((u) => u.user_id === user.id && u.is_frozen));
  assert.ok(list.data.stats.frozen >= 1);

  const unfreeze = await req(`/api/admin/users/${user.id}/unfreeze`, { method: "POST", token: tendikToken });
  assert.equal(unfreeze.status, 200);

  const again = await req(`/api/admin/users/${user.id}/unfreeze`, { method: "POST", token: tendikToken });
  assert.equal(again.status, 400, "Mencabut akun yang tidak beku harus ditolak");

  assert.ok(await login(user.email, user.password), "Setelah dicabut harus bisa login lagi");

  const { rows } = await db.query(
    `SELECT action_type FROM audit_logs
      WHERE entity_type = 'user' AND entity_id = $1
        AND action_type IN ('freeze_user', 'unfreeze_user')
      ORDER BY audit_id`,
    [user.id]
  );
  assert.deepEqual(rows.map((r) => r.action_type), ["freeze_user", "unfreeze_user"]);
});

test("#48 Pembekuan berakhir otomatis setelah tanggalnya lewat", async () => {
  const user = await createUser("Peminjam");
  await db.query(
    `UPDATE users SET frozen_at = NOW() - INTERVAL '2 days', frozen_until = NOW() - INTERVAL '1 minute',
            frozen_reason = 'Sudah lewat' WHERE user_id = $1`,
    [user.id]
  );
  assert.ok(await login(user.email, user.password), "Pembekuan yang sudah lewat tidak boleh memblokir login");
});

test("#48 Validasi freeze", async () => {
  const user = await createUser("Peminjam");
  const me = await req("/api/auth/me", { token: tendikToken });

  const past = await req(`/api/admin/users/${user.id}/freeze`, {
    method: "POST", token: tendikToken, body: { until: inDays(-1), reason: "Alasan cukup panjang" },
  });
  assert.equal(past.status, 400);

  const noReason = await req(`/api/admin/users/${user.id}/freeze`, {
    method: "POST", token: tendikToken, body: { until: inDays(3) },
  });
  assert.equal(noReason.status, 400);

  const self = await req(`/api/admin/users/${me.data.data.user.user_id}/freeze`, {
    method: "POST", token: tendikToken, body: { until: inDays(3), reason: "Membekukan diri sendiri" },
  });
  assert.equal(self.status, 400, "Tendik tidak boleh membekukan akun sendiri");

  await req(`/api/admin/users/${user.id}/status`, {
    method: "PATCH", token: tendikToken, body: { is_active: false },
  });
  const inactive = await req(`/api/admin/users/${user.id}/freeze`, {
    method: "POST", token: tendikToken, body: { until: inDays(3), reason: "Akun sudah nonaktif" },
  });
  assert.equal(inactive.status, 400, "Akun nonaktif tidak perlu dibekukan");
});

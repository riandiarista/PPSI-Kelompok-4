import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import app from "../src/app.js";
import db from "../src/config/db.js";

let server;
let baseUrl;
let tendikToken;
let kadepId;
let peminjamId;
let categoryId;
let itemId;
let requestId;
let loanId;
let originalGamification;

async function req(path, { method = "GET", body, token } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

async function login(email) {
  const res = await req("/api/auth/login", {
    method: "POST",
    body: { email, password: "password123" },
  });
  return res.body?.data;
}

before(async () => {
  await new Promise((resolve) => {
    server = app.listen(0, "127.0.0.1", resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  const tendik = await login("tendik@demo.test");
  const peminjam = await login("peminjam@demo.test");
  const kadep = await login("kadep@demo.test");
  assert.ok(tendik && peminjam && kadep, "Akun demo belum lengkap. Jalankan: npm run seed:dev");
  tendikToken = tendik.token;
  peminjamId = peminjam.user.user_id;
  kadepId = kadep.user.user_id;

  const stamp = Date.now();
  const category = await db.query(
    "INSERT INTO item_categories (category_name) VALUES ($1) RETURNING category_id",
    [`Kategori Handover Tes ${stamp}`]
  );
  categoryId = category.rows[0].category_id;

  const item = await db.query(
    `INSERT INTO items (category_id, item_name, availability_status)
     VALUES ($1, $2, 'available')
     RETURNING item_id`,
    [categoryId, `Barang Handover Tes ${stamp}`]
  );
  itemId = item.rows[0].item_id;

  const gamification = await db.query(
    "SELECT point_balance, discipline_level FROM user_gamifications WHERE user_id = $1",
    [peminjamId]
  );
  originalGamification = gamification.rows[0] || null;
});

after(async () => {
  if (loanId) {
    await db.query("DELETE FROM point_transactions WHERE loan_id = $1", [loanId]);
    await db.query("DELETE FROM return_inspections WHERE loan_id = $1", [loanId]);
    await db.query("DELETE FROM loan_transactions WHERE loan_id = $1", [loanId]);
  }
  if (requestId) {
    await db.query("DELETE FROM approval_decisions WHERE request_id = $1", [requestId]);
    await db.query("DELETE FROM loan_requests WHERE request_id = $1", [requestId]);
  }
  if (categoryId) {
    await db.query("DELETE FROM items WHERE category_id = $1", [categoryId]);
    await db.query("DELETE FROM item_categories WHERE category_id = $1", [categoryId]);
  }
  if (peminjamId && originalGamification) {
    await db.query(
      `UPDATE user_gamifications
          SET point_balance = $1, discipline_level = $2
        WHERE user_id = $3`,
      [originalGamification.point_balance, originalGamification.discipline_level, peminjamId]
    );
  } else if (peminjamId) {
    await db.query("DELETE FROM user_gamifications WHERE user_id = $1", [peminjamId]);
  }
  if (server) await new Promise((resolve) => server.close(resolve));
  await db.end();
});

test("Serah-terima memvalidasi inventaris dan pengembalian menyinkronkan histori, status, dan kondisi", async () => {
  const { rows } = await db.query(
    `INSERT INTO loan_requests
       (borrower_id, item_id, purpose, planned_start_at, planned_end_at, request_status)
     VALUES ($1, $2, 'Tes integrasi inventaris', NOW() - INTERVAL '1 hour',
             NOW() + INTERVAL '1 day', 'approved')
     RETURNING request_id`,
    [peminjamId, itemId]
  );
  requestId = rows[0].request_id;
  await db.query(
    `INSERT INTO approval_decisions (request_id, approver_id, decision)
     VALUES ($1, $2, 'approved')`,
    [requestId, kadepId]
  );

  await db.query(
    "UPDATE items SET availability_status = 'maintenance' WHERE item_id = $1",
    [itemId]
  );
  const unavailable = await req(`/api/handover/${requestId}/confirm`, {
    method: "POST",
    token: tendikToken,
    body: {},
  });
  assert.equal(unavailable.status, 409);

  await db.query(
    "UPDATE items SET availability_status = 'available', is_active = FALSE WHERE item_id = $1",
    [itemId]
  );
  const inactive = await req(`/api/handover/${requestId}/confirm`, {
    method: "POST",
    token: tendikToken,
    body: {},
  });
  assert.equal(inactive.status, 409);

  await db.query("UPDATE items SET is_active = TRUE WHERE item_id = $1", [itemId]);
  const handover = await req(`/api/handover/${requestId}/confirm`, {
    method: "POST",
    token: tendikToken,
    body: { handover_note: "Tes serah-terima" },
  });
  assert.equal(handover.status, 201);
  loanId = handover.body.data.loan_id;

  let state = await db.query(
    `SELECT lr.request_status, lt.transaction_status, i.availability_status
       FROM loan_requests lr
       JOIN loan_transactions lt ON lt.request_id = lr.request_id
       JOIN items i ON i.item_id = lr.item_id
      WHERE lr.request_id = $1`,
    [requestId]
  );
  assert.equal(state.rows[0].request_status, "completed");
  assert.equal(state.rows[0].transaction_status, "borrowed");
  assert.equal(state.rows[0].availability_status, "borrowed");

  await db.query(
    "UPDATE loan_transactions SET transaction_status = 'overdue' WHERE loan_id = $1",
    [loanId]
  );
  const active = await req("/api/handover/active", { token: tendikToken });
  assert.equal(active.status, 200);
  assert.ok(active.body.data.some((item) => item.loan_id === loanId));

  const preview = await req(
    `/api/handover/returns/${loanId}/preview?return_condition=minor_damage`,
    { token: tendikToken }
  );
  assert.equal(preview.status, 200);

  const returned = await req(`/api/handover/returns/${loanId}/confirm`, {
    method: "POST",
    token: tendikToken,
    body: { return_condition: "minor_damage", notes: "Tes kondisi" },
  });
  assert.equal(returned.status, 201);
  assert.equal(returned.body.data.availability_status, "maintenance");

  state = await db.query(
    `SELECT lt.transaction_status, i.availability_status, i.item_condition,
            ri.return_condition, ri.notes
       FROM loan_transactions lt
       JOIN loan_requests lr ON lr.request_id = lt.request_id
       JOIN items i ON i.item_id = lr.item_id
       JOIN return_inspections ri ON ri.loan_id = lt.loan_id
      WHERE lt.loan_id = $1`,
    [loanId]
  );
  assert.equal(state.rows[0].transaction_status, "returned");
  assert.equal(state.rows[0].availability_status, "maintenance");
  assert.equal(state.rows[0].item_condition, "minor_damage");
  assert.equal(state.rows[0].return_condition, "minor_damage");
  assert.equal(state.rows[0].notes, "Tes kondisi");
});

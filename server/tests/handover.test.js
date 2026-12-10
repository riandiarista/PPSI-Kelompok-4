import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import app from "../src/app.js";
import db from "../src/config/db.js";
import { lateHandoverDueAt } from "../src/services/handoverService.js";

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

test("Serah terima paling cepat H-1, ditolak bila ada jadwal lain sebelumnya, dan pengajuan kedaluwarsa dapat dibatalkan", async () => {
  const item = await db.query(
    `INSERT INTO items (category_id, item_name, availability_status)
     VALUES ($1, $2, 'available') RETURNING item_id`,
    [categoryId, `Barang H-1 Tes ${Date.now()}`]
  );
  const h1ItemId = item.rows[0].item_id;
  let h1LoanId = null;

  const insertApproved = async (startSql, endSql) => {
    const { rows } = await db.query(
      `INSERT INTO loan_requests
         (borrower_id, item_id, purpose, planned_start_at, planned_end_at, request_status)
       VALUES ($1, $2, 'Tes H-1', ${startSql}, ${endSql}, 'approved')
       RETURNING request_id`,
      [peminjamId, h1ItemId]
    );
    return rows[0].request_id;
  };
  const confirm = (id) => req(`/api/handover/${id}/confirm`, { method: "POST", token: tendikToken, body: {} });

  try {
    // Lebih dari H-1 sebelum mulai -> ditolak
    const farId = await insertApproved("NOW() + INTERVAL '3 days'", "NOW() + INTERVAL '4 days'");
    const far = await confirm(farId);
    assert.equal(far.status, 409);
    assert.match(far.body.message, /paling cepat/i);

    // H-1, tapi barang masih dijadwalkan untuk peminjaman lain sebelumnya -> ditolak
    const priorId = await insertApproved("NOW() - INTERVAL '1 hour'", "NOW() + INTERVAL '6 hours'");
    const earlyId = await insertApproved("NOW() + INTERVAL '12 hours'", "NOW() + INTERVAL '36 hours'");
    const list = await req("/api/handover/pending", { token: tendikToken });
    const earlyRow = list.body.data.find((r) => r.request_id === earlyId);
    assert.equal(earlyRow.is_early_window, true);
    assert.equal(earlyRow.can_handover, false);
    const blocked = await confirm(earlyId);
    assert.equal(blocked.status, 409);
    assert.match(blocked.body.message, /peminjaman lain/i);

    // Jadwal sebelumnya batal -> H-1 boleh, jatuh tempo tidak bergeser
    await db.query("UPDATE loan_requests SET request_status = 'cancelled' WHERE request_id = $1", [priorId]);
    const early = await confirm(earlyId);
    assert.equal(early.status, 201);
    h1LoanId = early.body.data.loan_id;
    assert.equal(new Date(early.body.data.due_at).toISOString(), earlyRow.due_at);

    // Batalkan pengajuan: belum lewat -> ditolak; sudah lewat -> dibatalkan
    const notYet = await req(`/api/handover/${farId}/cancel-expired`, { method: "POST", token: tendikToken, body: {} });
    assert.equal(notYet.status, 409);

    const expiredId = await insertApproved("NOW() - INTERVAL '4 days'", "NOW() - INTERVAL '3 days'");
    const cancelled = await req(`/api/handover/${expiredId}/cancel-expired`, {
      method: "POST",
      token: tendikToken,
      body: { reason: "Peminjam tidak datang" },
    });
    assert.equal(cancelled.status, 200);
    const { rows } = await db.query("SELECT request_status FROM loan_requests WHERE request_id = $1", [expiredId]);
    assert.equal(rows[0].request_status, "cancelled");
  } finally {
    if (h1LoanId) await db.query("DELETE FROM loan_transactions WHERE loan_id = $1", [h1LoanId]);
    await db.query("DELETE FROM loan_requests WHERE item_id = $1", [h1ItemId]);
  }
});

test("lateHandoverDueAt: durasi asli dihitung dari hari serah terima (WIB)", () => {
  // Jadwal 3 hari (24-26 Nov), diserahkan 10 Des 09:00 WIB -> jatuh tempo 12 Des 16:00 WIB
  const start = "2026-11-23T17:00:00Z"; // 24 Nov 00:00 WIB
  const end = "2026-11-26T17:00:00Z";   // 27 Nov 00:00 WIB (eksklusif)
  assert.equal(
    lateHandoverDueAt(start, end, new Date("2026-12-10T02:00:00Z")).toISOString(),
    "2026-12-12T09:00:00.000Z"
  );
  // Jadwal 1 hari, diserahkan 10 Des 17:00 WIB (lewat 16:00) -> besok 16:00 WIB
  assert.equal(
    lateHandoverDueAt("2026-11-30T17:00:00Z", "2026-12-01T17:00:00Z", new Date("2026-12-10T10:00:00Z")).toISOString(),
    "2026-12-11T09:00:00.000Z"
  );
});

test("Serah terima terlambat: wajib late_handover, jatuh tempo baru, ditolak bila bentrok jadwal", async () => {
  const item = await db.query(
    `INSERT INTO items (category_id, item_name, availability_status)
     VALUES ($1, $2, 'available') RETURNING item_id`,
    [categoryId, `Barang Telat Tes ${Date.now()}`]
  );
  const lateItemId = item.rows[0].item_id;
  let lateLoanId = null;
  const insertApproved = async (startSql, endSql) => {
    const { rows } = await db.query(
      `INSERT INTO loan_requests
         (borrower_id, item_id, purpose, planned_start_at, planned_end_at, request_status)
       VALUES ($1, $2, 'Tes telat', ${startSql}, ${endSql}, 'approved')
       RETURNING request_id`,
      [peminjamId, lateItemId]
    );
    return rows[0].request_id;
  };

  try {
    const lateId = await insertApproved("NOW() - INTERVAL '5 days'", "NOW() - INTERVAL '3 days'");

    // Tanpa late_handover -> ditolak
    const plain = await req(`/api/handover/${lateId}/confirm`, { method: "POST", token: tendikToken, body: {} });
    assert.equal(plain.status, 409);

    // Ada jadwal lain dalam rentang jatuh tempo baru -> ditolak
    const otherId = await insertApproved("NOW() + INTERVAL '2 hours'", "NOW() + INTERVAL '1 day'");
    const clash = await req(`/api/handover/${lateId}/confirm`, {
      method: "POST", token: tendikToken, body: { late_handover: true },
    });
    assert.equal(clash.status, 409);
    assert.match(clash.body.message, /peminjaman lain/i);

    // Jadwal lain batal -> serah terima terlambat berhasil dengan jatuh tempo baru
    await db.query("UPDATE loan_requests SET request_status = 'cancelled' WHERE request_id = $1", [otherId]);
    const list = await req("/api/handover/pending", { token: tendikToken });
    const row = list.body.data.find((r) => r.request_id === lateId);
    assert.ok(row.late_due_at);

    const ok = await req(`/api/handover/${lateId}/confirm`, {
      method: "POST", token: tendikToken, body: { late_handover: true, handover_note: "Datang terlambat" },
    });
    assert.equal(ok.status, 201);
    lateLoanId = ok.body.data.loan_id;
    assert.equal(ok.body.data.late_handover, true);
    assert.ok(new Date(ok.body.data.due_at).getTime() > Date.now());
    assert.equal(new Date(ok.body.data.due_at).toISOString(), row.late_due_at);
  } finally {
    if (lateLoanId) await db.query("DELETE FROM loan_transactions WHERE loan_id = $1", [lateLoanId]);
    await db.query("DELETE FROM loan_requests WHERE item_id = $1", [lateItemId]);
  }
});

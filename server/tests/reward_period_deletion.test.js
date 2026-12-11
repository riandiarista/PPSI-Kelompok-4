import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import jwt from "jsonwebtoken";
import app from "../src/app.js";
import db from "../src/config/db.js";
import { JWT_SECRET } from "../src/config/jwt.js";

test("Kadep hanya dapat menghapus periode tanpa riwayat transaksi atau penghargaan", async (t) => {
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const label = `Tes hapus periode ${Date.now()}`;
  const periodIds = [];
  let categoryId;
  let itemId;
  let requestId;
  let loanId;
  t.after(async () => {
    try {
      await db.query("DELETE FROM reward_awards WHERE period_id = ANY($1::int[])", [periodIds]);
      await db.query("DELETE FROM reward_periods WHERE period_id = ANY($1::int[])", [periodIds]);
      await db.query("DELETE FROM point_transactions WHERE reason = $1", [label]);
      if (loanId) {
        await db.query("DELETE FROM return_inspections WHERE loan_id = $1", [loanId]);
        await db.query("DELETE FROM loan_transactions WHERE loan_id = $1", [loanId]);
      }
      if (requestId) await db.query("DELETE FROM loan_requests WHERE request_id = $1", [requestId]);
      if (itemId) await db.query("DELETE FROM items WHERE item_id = $1", [itemId]);
      if (categoryId) await db.query("DELETE FROM item_categories WHERE category_id = $1", [categoryId]);
    } finally {
      await new Promise((resolve) => server.close(resolve));
      await db.end();
    }
  });

  const { rows } = await db.query("SELECT email, user_id FROM users WHERE email = ANY($1::text[])", [
    ["peminjam@demo.test", "tendik@demo.test", "kadep@demo.test"],
  ]);
  const users = Object.fromEntries(rows.map(({ email, user_id }) => [email.split("@")[0], user_id]));
  assert.equal(rows.length, 3, "Jalankan npm run seed:dev untuk menyiapkan akun demo");

  async function call(path, { method = "GET", role = "kadep", body } = {}) {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/points${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${jwt.sign({ user_id: users[role] }, JWT_SECRET)}`,
        "Content-Type": "application/json",
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: res.status === 204 ? null : await res.json() };
  }

  const path = (id) => `/admin/periods/${id}`;
  const remove = (id, role) => call(path(id), { method: "DELETE", role });
  const board = (id) => call(`${path(id)}/leaderboard`);
  const periodBody = (day) => ({
    period_name: `${label} ${day}`, started_at: `2190-03-${day}`, ended_at: `2190-03-${day}`, finalization_mode: "manual",
  });
  async function create(day) {
    const res = await call("/admin/periods", { method: "POST", body: periodBody(day) });
    assert.equal(res.status, 201, res.body?.message);
    const id = res.body.data.period_id;
    periodIds.push(id);
    return id;
  }

  const empty = await create("01");
  const withPoints = await create("02");
  const withHandover = await create("03");
  const withReturn = await create("04");
  const withAward = await create("05");
  const withReset = await create("06");
  const concurrent = await create("07");
  await db.query(
    `INSERT INTO point_transactions (user_id, points_delta, transaction_type, reason, created_at) VALUES
       ($1, 5, 'manual_adjustment', $2, '2190-03-01T17:00:00Z'),
       ($1, -5, 'manual_adjustment', $2, '2190-03-02T16:59:59Z')`,
    [users.peminjam, label]
  );

  assert.equal((await remove(empty, "peminjam")).status, 403);
  assert.equal((await remove(empty, "tendik")).status, 403);
  assert.equal((await remove("invalid")).status, 400);
  assert.equal((await board(empty)).body.data.period.delete_block_reason, null);
  assert.equal((await remove(empty)).status, 204);
  assert.equal((await remove(empty)).status, 404);
  assert.equal((await db.query(
    `SELECT 1 FROM audit_logs WHERE actor_user_id = $1 AND entity_id = $2 AND action_type = 'delete_reward_period'`,
    [users.kadep, empty]
  )).rowCount, 1);

  const pointsBoard = (await board(withPoints)).body.data;
  assert.equal(pointsBoard.leaderboard[0].period_points, 0);
  assert.match(pointsBoard.period.delete_block_reason, /transaksi poin/);
  assert.equal((await remove(withPoints)).status, 409);
  assert.equal((await call(path(withPoints), { method: "PUT", body: periodBody("08") })).status, 409);
  assert.equal((await call(path(withPoints), { method: "PUT", body: { ...periodBody("02"), period_name: "Nama diperbaiki" } })).status, 200);

  categoryId = (await db.query("INSERT INTO item_categories (category_name) VALUES ($1) RETURNING category_id", [label])).rows[0].category_id;
  itemId = (await db.query("INSERT INTO items (category_id, item_name) VALUES ($1, $2) RETURNING item_id", [categoryId, label])).rows[0].item_id;
  requestId = (await db.query(
    `INSERT INTO loan_requests (borrower_id, item_id, purpose, planned_start_at, planned_end_at, request_status)
     VALUES ($1, $2, $3, '2190-03-03T00:00:00+07:00', '2190-03-05T00:00:00+07:00', 'completed') RETURNING request_id`,
    [users.peminjam, itemId, label]
  )).rows[0].request_id;
  loanId = (await db.query(
    `INSERT INTO loan_transactions (request_id, handover_by, handover_at, due_at, transaction_status)
     VALUES ($1, $2, '2190-03-03T08:00:00+07:00', '2190-03-04T16:00:00+07:00', 'returned') RETURNING loan_id`,
    [requestId, users.tendik]
  )).rows[0].loan_id;
  await db.query(
    `INSERT INTO return_inspections (loan_id, confirmed_by, returned_at, confirmed_at, return_condition)
     VALUES ($1, $2, '2190-03-04T10:00:00+07:00', '2190-03-04T10:00:00+07:00', 'good')`,
    [loanId, users.tendik]
  );
  assert.equal((await remove(withHandover)).status, 409);
  assert.equal((await board(withReturn)).body.data.leaderboard.length, 0);
  assert.equal((await remove(withReturn)).status, 409);

  await db.query(`INSERT INTO reward_awards (period_id, reward_id, user_id)
                  SELECT $1, reward_id, $2 FROM rewards ORDER BY reward_id LIMIT 1`, [withAward, users.peminjam]);
  assert.match((await remove(withAward)).body.message, /penghargaan/);
  await db.query(`INSERT INTO audit_logs (action_type, entity_type, entity_id, details)
                  VALUES ('finalize_reward_period', 'reward_period', $1, '{"users_reset": 1}')`, [withReset]);
  assert.match((await remove(withReset)).body.message, /reset poin/);

  const writer = await db.connect();
  let pendingDelete;
  try {
    await writer.query("BEGIN");
    await writer.query(
      `INSERT INTO point_transactions (user_id, points_delta, transaction_type, reason, created_at)
       VALUES ($1, 1, 'manual_adjustment', $2, '2190-03-07T08:00:00+07:00')`,
      [users.peminjam, label]
    );
    pendingDelete = remove(concurrent);
    let waiting = false;
    for (let i = 0; i < 100 && !waiting; i++) {
      const { rowCount } = await writer.query(
        "SELECT 1 FROM pg_locks WHERE relation = 'point_transactions'::regclass AND mode = 'ShareLock' AND NOT granted"
      );
      waiting = rowCount > 0;
      if (!waiting) await sleep(10);
    }
    assert.ok(waiting, "Penghapusan menunggu transaksi poin yang sedang ditulis");
    await writer.query("COMMIT");
    assert.equal((await pendingDelete).status, 409);
  } finally {
    await writer.query("ROLLBACK");
    writer.release();
    await pendingDelete;
  }
});

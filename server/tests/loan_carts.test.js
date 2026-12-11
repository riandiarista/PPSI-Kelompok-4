import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import jwt from "jsonwebtoken";
import app from "../src/app.js";
import db from "../src/config/db.js";
import { JWT_SECRET } from "../src/config/jwt.js";
import { setTransporter } from "../src/services/emailService.js";
import { todayWib } from "../src/services/loanService.js";
import { recordHandover } from "../src/services/handoverService.js";
import { getPointSettings } from "../src/services/pointSettingsService.js";
import { getDueReminderTargets } from "../src/services/reminderService.js";
import { setAutoNotifyInTest as setAutoNotifyKadepInTest, waitForKadepNotificationQueue } from "../src/services/kadepNotificationService.js";
import { setAutoNotifyTendikInTest, waitForTendikNotificationQueue } from "../src/services/tendikNotificationService.js";
import { setAutoNotifyBorrowerInTest, waitForBorrowerNotificationQueue } from "../src/services/borrowerNotificationService.js";

const DAY = 86_400_000;
const dateIn = (days) => todayWib(new Date(Date.now() + days * DAY));

test("Keranjang atomik, dengan jadwal, keputusan, serah terima, poin, dan email terpisah per barang", async (t) => {
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const stamp = Date.now();
  const borrowerEmail = `cart.${stamp}@test.local`;
  const emails = [];
  const oldWhitelist = process.env.TENDIK_NOTIFICATION_EMAILS;
  let categoryId;
  let borrowerId;
  t.after(async () => {
    await Promise.all([
      waitForKadepNotificationQueue(), waitForTendikNotificationQueue(), waitForBorrowerNotificationQueue(),
    ]);
    setAutoNotifyKadepInTest(false);
    setAutoNotifyTendikInTest(false);
    setAutoNotifyBorrowerInTest(false);
    setTransporter(null);
    if (oldWhitelist === undefined) delete process.env.TENDIK_NOTIFICATION_EMAILS;
    else process.env.TENDIK_NOTIFICATION_EMAILS = oldWhitelist;
    await new Promise((resolve) => server.close(resolve));
    try {
      if (borrowerId) {
        await db.query("DELETE FROM point_transactions WHERE user_id = $1", [borrowerId]);
        const loans = "SELECT lt.loan_id FROM loan_transactions lt JOIN loan_requests lr USING (request_id) WHERE lr.borrower_id = $1";
        await db.query(`DELETE FROM return_inspections WHERE loan_id IN (${loans})`, [borrowerId]);
        await db.query("DELETE FROM loan_transactions WHERE request_id IN (SELECT request_id FROM loan_requests WHERE borrower_id = $1)", [borrowerId]);
        await db.query("DELETE FROM approval_decisions WHERE request_id IN (SELECT request_id FROM loan_requests WHERE borrower_id = $1)", [borrowerId]);
        await db.query("DELETE FROM loan_requests WHERE borrower_id = $1", [borrowerId]);
        await db.query("DELETE FROM loan_carts WHERE borrower_id = $1", [borrowerId]);
        await db.query("DELETE FROM user_gamifications WHERE user_id = $1", [borrowerId]);
        await db.query("UPDATE users SET is_active = FALSE, deleted_at = NOW() WHERE user_id = $1", [borrowerId]);
      }
      if (categoryId) {
        await db.query("DELETE FROM items WHERE category_id = $1", [categoryId]);
        await db.query("DELETE FROM item_categories WHERE category_id = $1", [categoryId]);
      }
    } finally {
      await db.end();
    }
  });

  const { rows: [borrower] } = await db.query(
    `INSERT INTO users (role_id, full_name, email, password_hash, registration_status)
     SELECT role_id, 'Peminjam Keranjang', $1, 'unused', 'approved' FROM roles WHERE LOWER(role_name) = 'peminjam'
     RETURNING user_id`,
    [borrowerEmail]
  );
  borrowerId = borrower.user_id;
  const kadepEmail = "kadep@demo.test";
  const tendikEmail = "tendik@demo.test";
  const { rows: staff } = await db.query("SELECT user_id, email FROM users WHERE email IN ($1, $2)", [kadepEmail, tendikEmail]);
  const staffByEmail = new Map(staff.map((user) => [user.email, user.user_id]));
  assert.equal(staff.length, 2, "Jalankan npm run seed:dev untuk akun demo");
  const kadepId = staffByEmail.get(kadepEmail);
  const tendikId = staffByEmail.get(tendikEmail);
  process.env.TENDIK_NOTIFICATION_EMAILS = tendikEmail;

  const { rows: [category] } = await db.query(
    "INSERT INTO item_categories (category_name) VALUES ($1) RETURNING category_id", [`Keranjang ${stamp}`]
  );
  categoryId = category.category_id;
  const { rows: assets } = await db.query(
    `INSERT INTO items (category_id, item_name, availability_status)
     VALUES ($1, $2, 'available'), ($1, $3, 'available'), ($1, $4, 'available'), ($1, $5, 'maintenance')
     RETURNING item_id, item_name`,
    [categoryId, `Laptop ${stamp}`, `Proyektor ${stamp}`, `Kamera ${stamp}`, `Mikrofon ${stamp}`]
  );
  const [laptop, projector, camera, unavailable] = assets;

  async function call(path, userId, body) {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { Authorization: `Bearer ${jwt.sign({ user_id: userId }, JWT_SECRET)}`, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, ...await res.json() };
  }

  const rows = [
    { item_id: laptop.item_id, borrow_date: dateIn(1), duration_days: 1 },
    { item_id: projector.item_id, borrow_date: dateIn(3), duration_days: 2 },
    { item_id: camera.item_id, borrow_date: dateIn(4), duration_days: 1 },
  ];
  const submit = (items) => call("/loans/request", borrowerId, { purpose: "Kegiatan laboratorium", items });
  const status = (cartId) => call(`/loans/my-requests?cart_id=${cartId}`, borrowerId);
  setTransporter({ async sendMail(mail) { emails.push(mail); return { messageId: `mail-${emails.length}` }; } });
  setAutoNotifyKadepInTest(true);
  setAutoNotifyTendikInTest(true);
  setAutoNotifyBorrowerInTest(true);

  assert.equal((await submit([rows[0], { ...rows[1], borrow_date: undefined }])).status, 400);
  assert.equal((await submit([rows[0], rows[0]])).status, 400);
  const blocked = await submit([rows[0], { ...rows[1], item_id: unavailable.item_id }]);
  assert.equal(blocked.status, 409);
  assert.equal(blocked.data.item_id, unavailable.item_id);
  assert.equal((await db.query("SELECT 1 FROM loan_carts WHERE borrower_id = $1", [borrowerId])).rowCount, 0);
  await waitForKadepNotificationQueue();
  assert.equal(emails.length, 0);

  // Keranjang dikirim bersamaan dengan urutan barang berbeda. Satu berhasil, satu bentrok.
  const results = await Promise.all([submit(rows), submit([rows[1], rows[0], rows[2]])]);
  assert.deepEqual(results.map((res) => res.status).sort(), [201, 409]);
  const cart = results.find((res) => res.status === 201).data;
  const [a, b, c] = assets.slice(0, 3).map(({ item_id }) => cart.items.find((item) => item.item_id === item_id));
  assert.equal(new Set(cart.items.map((item) => item.cart_id)).size, 1);
  assert.equal(a.cart_id, cart.cart_id);
  assert.equal(todayWib(new Date(a.planned_start_at)), rows[0].borrow_date);
  assert.equal(todayWib(new Date(b.planned_start_at)), rows[1].borrow_date);
  assert.equal(b.duration_days, 2);
  assert.equal((await call(`/loans/my-requests?cart_id=${cart.cart_id}`, tendikId)).status, 403);

  await waitForKadepNotificationQueue();
  const kadepMails = emails.filter((mail) => mail.to === kadepEmail);
  // Satu keranjang → satu email gabungan ke Kadep yang memuat seluruh barang.
  assert.equal(kadepMails.length, 1);
  for (const item of [a, b, c]) {
    assert.ok(kadepMails[0].text.includes(`request_id=${item.request_id}`));
  }

  assert.equal((await call(`/loans/${a.request_id}/approve`, kadepId, {})).status, 200);
  assert.equal((await call(`/loans/${c.request_id}/reject`, kadepId, { reason: "Uji penolakan" })).status, 200);
  const partial = await status(cart.cart_id);
  assert.equal(partial.counts.approved, 1);
  assert.equal(partial.counts.pending, 1);
  assert.equal(partial.counts.rejected, 1);
  assert.equal((await call(`/loans/${b.request_id}/approve`, kadepId, {})).status, 200);
  await waitForTendikNotificationQueue();
  const tendikMails = emails.filter((mail) => mail.to === tendikEmail);
  assert.equal(tendikMails.length, 2);

  const firstHandover = await call(`/handover/${a.request_id}/confirm`, tendikId, {});
  assert.equal(firstHandover.status, 201, firstHandover.message);
  assert.equal((await call(`/handover/${b.request_id}/confirm`, tendikId, {})).status, 409);
  assert.equal((await status(cart.cart_id)).counts.approved, 1);
  const firstLoan = firstHandover.data;
  const reminderTargets = await getDueReminderTargets({ now: new Date(firstLoan.due_at) });
  assert.deepEqual(reminderTargets.filter((row) => row.borrower_id === borrowerId).map((row) => row.loan_id), [firstLoan.loan_id]);

  const secondLoan = await recordHandover({ requestId: b.request_id, tendikId, now: new Date(b.planned_start_at) });
  assert.notEqual(firstLoan.due_at, secondLoan.due_at.toISOString());
  const { rules } = await getPointSettings();
  const returnItem = (loanId, time) => call(`/handover/returns/${loanId}/confirm`, tendikId, { return_condition: "good", returned_at: time });
  const firstReturn = await returnItem(firstLoan.loan_id, firstLoan.handover_at);
  assert.equal(firstReturn.status, 201);
  assert.equal(firstReturn.data.gamification.point_delta, rules.ON_TIME_GOOD);
  const midReturn = await status(cart.cart_id);
  assert.equal(midReturn.counts.returned, 1);
  assert.equal(midReturn.counts.borrowed, 1);
  assert.equal(midReturn.counts.rejected, 1);

  const lateReturn = new Date(secondLoan.due_at.getTime() + 60_000);
  const secondReturn = await returnItem(secondLoan.loan_id, lateReturn);
  assert.equal(secondReturn.status, 201);
  assert.equal(secondReturn.data.late_days, 1);
  assert.equal(secondReturn.data.gamification.point_delta, Math.max(-rules.ON_TIME_GOOD, rules.LATE_PER_DAY));
  assert.equal((await returnItem(secondLoan.loan_id, lateReturn)).status, 409);
  const finalStatus = await status(cart.cart_id);
  assert.equal(finalStatus.counts.returned, 2);
  assert.equal(finalStatus.data.find((item) => item.request_id === b.request_id).point_delta, secondReturn.data.gamification.point_delta);

  await waitForBorrowerNotificationQueue();
  const borrowerMails = emails.filter((mail) => mail.to === borrowerEmail);
  assert.equal(borrowerMails.length, 7);
  for (const item of [a, b]) {
    assert.equal(borrowerMails.filter((mail) => mail.text.includes(`request_id=${item.request_id}`)).length, 3);
  }
  assert.equal(borrowerMails.filter((mail) => mail.text.includes(`request_id=${c.request_id}`)).length, 1);
  assert.ok(borrowerMails.some((mail) => mail.subject.includes(b.item_name) && mail.text.includes("Keterlambatan: 1 hari")));
});

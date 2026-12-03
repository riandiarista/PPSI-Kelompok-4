import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import app from "../src/app.js";
import db from "../src/config/db.js";
import { setTransporter } from "../src/services/emailService.js";
import {
  buildBorrowerStatusUrl,
  buildLoanApprovedBorrowerEmail,
  enqueueBorrowerApprovedNotification,
  sendLoanApprovedNotificationToBorrowerNow,
  setAutoNotifyBorrowerInTest,
  waitForBorrowerNotificationQueue,
} from "../src/services/borrowerNotificationService.js";
import { waitForTendikNotificationQueue } from "../src/services/tendikNotificationService.js";

// ============================================================================
// 1. UNIT TEST: URL Status & Template HTML Email Peminjam
// ============================================================================

describe("Unit: Template Email Persetujuan ke Peminjam", () => {
  test("buildBorrowerStatusUrl menghasilkan URL halaman status peminjam", () => {
    assert.equal(
      buildBorrowerStatusUrl(42, "http://localhost:5173/"),
      "http://localhost:5173/peminjam/status?request_id=42"
    );
  });

  test("template responsif, ter-escape, berisi jadwal ambil & batas kembali, serta CTA", () => {
    const email = buildLoanApprovedBorrowerEmail({
      requestId: 105,
      borrowerName: "Siti Rahmawati",
      approverName: "Dr. Kadep Bahasa Inggris",
      approvedAt: new Date("2026-12-05T09:30:00+07:00"),
      itemName: "Proyektor Epson EB-X400",
      categoryName: "Elektronik",
      purpose: "Seminar <uji coba>",
      plannedStartAt: new Date("2026-12-07T00:00:00+07:00"),
      plannedEndAt: new Date("2026-12-10T00:00:00+07:00"), // 7 - 9 Des
      durationDays: 3,
      statusUrl: "http://localhost:5173/peminjam/status?request_id=105",
    });

    assert.match(email.subject, /Disetujui: Proyektor Epson EB-X400/);
    assert.match(email.html, /name="viewport"/i);
    assert.doesNotMatch(email.html, /<uji coba>/);
    assert.match(email.html, /&lt;uji coba&gt;/);

    const ordered = [
      "Yth. <strong>Siti Rahmawati</strong>",
      "Disetujui oleh Dr. Kadep Bahasa Inggris",
      "Proyektor Epson EB-X400",
      "Durasi: 3 hari",
      "Ambil Barang Mulai",
      "Senin, 7 Desember 2026",
      "Batas Pengembalian",
      "Rabu, 9 Desember 2026",
      "Langkah selanjutnya",
      "http://localhost:5173/peminjam/status?request_id=105",
      "Lihat Status Peminjaman",
    ];
    let last = -1;
    for (const marker of ordered) {
      const idx = email.html.indexOf(marker, last + 1);
      assert.ok(idx > last, `Marker "${marker}" harus muncul setelah posisi ${last}`);
      last = idx;
    }

    assert.match(email.text, /Batas pengembalian\s+: Rabu, 9 Desember 2026/);
  });
});

// ============================================================================
// 2. INTEGRASI: Email ke Peminjam saat Kadep Menyetujui Pengajuan
// ============================================================================

describe("Integrasi: Notifikasi Email Persetujuan ke Peminjam", () => {
  let server;
  let baseUrl;
  let borrowerId;
  let otherBorrowerId;
  let kadepId;
  let kadepToken;
  let categoryId;
  let itemId;
  let requestId;
  let pendingRequestId;
  const suffix = `${Date.now()}.${Math.round(Math.random() * 1e5)}`;
  const kadepEmail = `kadep.bn.${suffix}@test.local`;
  const borrowerEmail = `peminjam.bn.${suffix}@test.local`;
  const otherBorrowerEmail = `peminjam.lain.bn.${suffix}@test.local`;

  async function insertUser(role, name, email, hash) {
    const { rows } = await db.query(
      `INSERT INTO users (role_id, full_name, email, password_hash, registration_status, auth_provider, email_verified, is_active)
       SELECT role_id, $2, $3, $4, 'approved', 'local', TRUE, TRUE FROM roles WHERE role_name = $1
       RETURNING user_id`,
      [role, name, email, hash]
    );
    return rows[0].user_id;
  }

  async function insertPendingRequest(borrower, startOffsetDays, durationDays) {
    const { rows } = await db.query(
      `INSERT INTO loan_requests (borrower_id, item_id, purpose, planned_start_at, planned_end_at, review_queue_date)
       VALUES ($1, $2, 'Praktikum microteaching',
               date_trunc('day', NOW()) + make_interval(days => $3::int),
               date_trunc('day', NOW()) + make_interval(days => $3::int + $4::int),
               CURRENT_DATE)
       RETURNING request_id`,
      [borrower, itemId, startOffsetDays, durationDays]
    );
    return rows[0].request_id;
  }

  before(async () => {
    await new Promise((resolve) => {
      server = app.listen(0, "127.0.0.1", resolve);
    });
    baseUrl = `http://127.0.0.1:${server.address().port}`;

    const hash = await bcrypt.hash("password123", 10);
    borrowerId = await insertUser("Peminjam", "Peminjam Notif Setuju", borrowerEmail, hash);
    otherBorrowerId = await insertUser("Peminjam", "Peminjam Lain", otherBorrowerEmail, hash);
    kadepId = await insertUser("Kadep", "Kadep Penyetuju BN", kadepEmail, hash);

    const { rows: cRows } = await db.query(
      `INSERT INTO item_categories (category_name) VALUES ($1) RETURNING category_id`,
      [`Kategori Notif Peminjam ${suffix}`]
    );
    categoryId = cRows[0].category_id;

    const { rows: iRows } = await db.query(
      `INSERT INTO items (category_id, item_name, item_condition, availability_status, is_active)
       VALUES ($1, $2, 'good', 'available', TRUE) RETURNING item_id`,
      [categoryId, `Speaker Notif ${suffix}`]
    );
    itemId = iRows[0].item_id;

    requestId = await insertPendingRequest(borrowerId, 2, 3);
    pendingRequestId = await insertPendingRequest(otherBorrowerId, 20, 1);

    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: kadepEmail, password: "password123" }),
    });
    kadepToken = (await loginRes.json()).data.token;
  });

  after(async () => {
    setAutoNotifyBorrowerInTest(false);
    setTransporter(null);
    try {
      const reqIds = [requestId, pendingRequestId].filter(Boolean);
      if (reqIds.length > 0) {
        await db.query("DELETE FROM approval_decisions WHERE request_id = ANY($1::int[])", [reqIds]);
        await db.query("DELETE FROM loan_requests WHERE request_id = ANY($1::int[])", [reqIds]);
      }
      if (itemId) await db.query("DELETE FROM items WHERE item_id = $1", [itemId]);
      if (categoryId) await db.query("DELETE FROM item_categories WHERE category_id = $1", [categoryId]);
      const userIds = [borrowerId, otherBorrowerId, kadepId].filter(Boolean);
      await db.query(
        "UPDATE users SET deleted_at = NOW(), is_active = FALSE WHERE user_id = ANY($1::int[])",
        [userIds]
      );
    } finally {
      if (server) {
        server.closeAllConnections?.();
        await new Promise((resolve) => server.close(resolve));
      }
      await db.end();
    }
  });

  test("Pengajuan yang belum disetujui tidak memicu email ke peminjam", async () => {
    const result = await sendLoanApprovedNotificationToBorrowerNow({
      requestId: pendingRequestId,
      mailer: { async sendMail() { throw new Error("tidak boleh dipanggil"); } },
    });
    assert.equal(result.reason, "request_not_approved");
    assert.equal(result.sent, 0);
  });

  test("Kadep menyetujui -> hanya peminjam pemilik pengajuan yang menerima email", async () => {
    const sent = [];
    setTransporter({
      async sendMail(mail) {
        sent.push(mail);
        return { messageId: `mock-${sent.length}@test.local` };
      },
    });
    setAutoNotifyBorrowerInTest(true);

    const res = await fetch(`${baseUrl}/api/loans/${requestId}/approve`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${kadepToken}` },
      body: JSON.stringify({}),
    });
    assert.equal(res.status, 200, await res.clone().text());

    await waitForBorrowerNotificationQueue();
    await waitForTendikNotificationQueue();

    const toBorrower = sent.filter((m) => m.to === borrowerEmail);
    assert.equal(toBorrower.length, 1, "Peminjam harus menerima tepat 1 email");
    assert.equal(sent.find((m) => m.to === otherBorrowerEmail), undefined, "Peminjam lain tidak boleh menerima email");

    const mail = toBorrower[0];
    assert.match(mail.subject, new RegExp(`Disetujui: Speaker Notif ${suffix}`));
    assert.match(mail.html, /Yth\. <strong>Peminjam Notif Setuju<\/strong>/);
    assert.match(mail.html, /Disetujui oleh Kadep Penyetuju BN/);
    assert.match(mail.html, /Durasi: 3 hari/);
    assert.match(mail.html, new RegExp(`/peminjam/status\\?request_id=${requestId}`));

    const { rows } = await db.query(
      `SELECT 1 FROM audit_logs WHERE action_type = 'notify_borrower_loan_approved' AND entity_id = $1`,
      [requestId]
    );
    assert.ok(rows.length >= 1, "Audit log notifikasi peminjam harus tercatat");
  });

  test("Background job mencoba ulang jika SMTP gagal sementara", async () => {
    setAutoNotifyBorrowerInTest(false);
    setTransporter(null);

    let attempts = 0;
    const enq = enqueueBorrowerApprovedNotification(requestId, {
      mailer: {
        async sendMail() {
          attempts++;
          if (attempts === 1) throw new Error("Simulasi gangguan SMTP sementara");
          return { messageId: "retry-ok" };
        },
      },
      maxAttempts: 2,
      retryDelayMs: 10,
    });
    assert.equal(enq.queued, true);

    await waitForBorrowerNotificationQueue();
    assert.equal(attempts, 2);
  });

  test("request_not_found untuk ID yang tidak ada", async () => {
    const result = await sendLoanApprovedNotificationToBorrowerNow({ requestId: 99999999 });
    assert.equal(result.reason, "request_not_found");
  });
});

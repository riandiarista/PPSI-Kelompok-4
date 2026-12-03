import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import app from "../src/app.js";
import db from "../src/config/db.js";
import { setTransporter } from "../src/services/emailService.js";
import {
  buildLoanApprovedTendikEmail,
  buildTendikHandoverUrl,
  enqueueLoanApprovedNotification,
  sendLoanApprovedNotificationToTendikNow,
  setAutoNotifyTendikInTest,
  waitForTendikNotificationQueue,
} from "../src/services/tendikNotificationService.js";

// ============================================================================
// 1. UNIT TEST: URL Serah Terima & Template HTML Email Tendik
// ============================================================================

describe("Unit: Template Email Notifikasi Serah Terima ke Tendik", () => {
  test("buildTendikHandoverUrl menghasilkan URL halaman serah terima yang bersih", () => {
    assert.equal(
      buildTendikHandoverUrl(42, "http://localhost:5173/"),
      "http://localhost:5173/tendik/serah-terima?request_id=42"
    );
  });

  test("template HTML responsif, ter-escape, dan berurutan + CTA Proses Serah Terima", () => {
    const email = buildLoanApprovedTendikEmail({
      requestId: 105,
      tendikName: "Tendik Penguji",
      approverName: "Dr. Kadep Bahasa Inggris",
      approvedAt: new Date("2026-12-05T09:30:00+07:00"),
      borrowerName: "Siti Rahmawati",
      borrowerNim: "2211521007",
      borrowerJurusan: "Pendidikan Bahasa Inggris",
      borrowerEmail: "siti@test.local",
      itemName: "Proyektor Epson EB-X400",
      categoryName: "Elektronik Presentasi",
      itemCondition: "good",
      purpose: "Seminar <uji coba>",
      plannedStartAt: new Date("2026-12-07T00:00:00+07:00"),
      plannedEndAt: new Date("2026-12-10T00:00:00+07:00"),
      durationDays: 3,
      handoverUrl: "http://localhost:5173/tendik/serah-terima?request_id=105",
    });

    assert.match(email.subject, /Siap Serah Terima/);
    assert.match(email.subject, /Proyektor Epson EB-X400/);
    assert.match(email.html, /name="viewport"/i);
    assert.match(email.html, /@media only screen and \(max-width: 620px\)/i);
    assert.doesNotMatch(email.html, /<uji coba>/);
    assert.match(email.html, /&lt;uji coba&gt;/);

    const ordered = [
      "Disetujui oleh Dr. Kadep Bahasa Inggris",
      "Nama Peminjam",
      "Siti Rahmawati",
      "2211521007",
      "Pendidikan Bahasa Inggris",
      "siti@test.local",
      "Proyektor Epson EB-X400",
      "Jadwal Peminjaman",
      "Durasi: 3 hari",
      "Serah Terima Mulai",
      "http://localhost:5173/tendik/serah-terima?request_id=105",
      "Proses Serah Terima",
    ];
    let last = -1;
    for (const marker of ordered) {
      const idx = email.html.indexOf(marker, last + 1);
      assert.ok(idx > last, `Marker "${marker}" harus muncul setelah posisi ${last}`);
      last = idx;
    }

    assert.match(email.text, /DISETUJUI oleh Dr\. Kadep Bahasa Inggris/);
    assert.match(email.text, /Proses Serah Terima:\nhttp:\/\/localhost:5173\/tendik\/serah-terima\?request_id=105/);
  });

  test("fallback rapi ketika NIM, Jurusan, dan nama Kadep kosong", () => {
    const email = buildLoanApprovedTendikEmail({
      requestId: 12,
      borrowerName: "Budi",
      itemName: "Kabel HDMI",
      categoryName: "Aksesoris",
      purpose: "Presentasi",
      plannedStartAt: new Date("2026-12-07T00:00:00+07:00"),
      plannedEndAt: new Date("2026-12-08T00:00:00+07:00"),
    });
    assert.match(email.html, /Belum diisi/);
    assert.match(email.html, /Disetujui oleh Ketua Departemen/);
    assert.match(email.html, /Durasi: 1 hari/);
  });
});

// ============================================================================
// 2. INTEGRASI: Background Job Async saat Kadep Menyetujui Pengajuan
// ============================================================================

describe("Integrasi: Notifikasi Email Serah Terima ke Tendik", () => {
  let server;
  let baseUrl;
  let borrowerId;
  let kadepId;
  let kadepToken;
  let activeTendikId;
  let activeTendik2Id;
  let inactiveTendikId;
  let categoryId;
  let itemId;
  let requestId;
  let pendingRequestId;
  const suffix = `${Date.now()}.${Math.round(Math.random() * 1e5)}`;
  const kadepEmail = `kadep.st.${suffix}@test.local`;
  const tendikEmail = `tendik.aktif.${suffix}@test.local`;
  const tendik2Email = `tendik.aktif2.${suffix}@test.local`;
  const inactiveTendikEmail = `tendik.nonaktif.${suffix}@test.local`;
  const borrowerEmail = `peminjam.st.${suffix}@test.local`;

  async function insertUser(role, name, email, hash, { active = true, nim = null, jurusan = null } = {}) {
    const { rows } = await db.query(
      `INSERT INTO users (role_id, full_name, email, nim, jurusan, password_hash, registration_status, auth_provider, email_verified, is_active)
       SELECT role_id, $2, $3, $4, $5, $6, 'approved', 'local', TRUE, $7
         FROM roles WHERE role_name = $1
       RETURNING user_id`,
      [role, name, email, nim, jurusan, hash, active]
    );
    return rows[0].user_id;
  }

  async function insertPendingRequest(startOffsetDays, durationDays) {
    const { rows } = await db.query(
      `INSERT INTO loan_requests (borrower_id, item_id, purpose, planned_start_at, planned_end_at, review_queue_date)
       VALUES ($1, $2, 'Dokumentasi seminar jurusan',
               date_trunc('day', NOW()) + make_interval(days => $3::int),
               date_trunc('day', NOW()) + make_interval(days => $3::int + $4::int),
               CURRENT_DATE)
       RETURNING request_id`,
      [borrowerId, itemId, startOffsetDays, durationDays]
    );
    return rows[0].request_id;
  }

  // Tes ini mengatur sendiri daftar penerima; abaikan nilai dari .env
  const originalWhitelist = process.env.TENDIK_NOTIFICATION_EMAILS;

  before(async () => {
    delete process.env.TENDIK_NOTIFICATION_EMAILS;
    await new Promise((resolve) => {
      server = app.listen(0, "127.0.0.1", resolve);
    });
    baseUrl = `http://127.0.0.1:${server.address().port}`;

    const hash = await bcrypt.hash("password123", 10);
    borrowerId = await insertUser("Peminjam", "Mahasiswa Serah Terima", borrowerEmail, hash, {
      nim: "2311522099",
      jurusan: "Sastra Inggris",
    });
    kadepId = await insertUser("Kadep", "Kadep Penyetuju ST", kadepEmail, hash);
    activeTendikId = await insertUser("Tendik", "Tendik Aktif 1", tendikEmail, hash);
    activeTendik2Id = await insertUser("Tendik", "Tendik Aktif 2", tendik2Email, hash);
    inactiveTendikId = await insertUser("Tendik", "Tendik Nonaktif", inactiveTendikEmail, hash, { active: false });

    const { rows: cRows } = await db.query(
      `INSERT INTO item_categories (category_name) VALUES ($1) RETURNING category_id`,
      [`Kategori Notif Tendik ${suffix}`]
    );
    categoryId = cRows[0].category_id;

    const { rows: iRows } = await db.query(
      `INSERT INTO items (category_id, item_name, item_condition, availability_status, is_active)
       VALUES ($1, $2, 'good', 'available', TRUE) RETURNING item_id`,
      [categoryId, `Tripod Notif ${suffix}`]
    );
    itemId = iRows[0].item_id;

    requestId = await insertPendingRequest(3, 2);
    pendingRequestId = await insertPendingRequest(10, 1);

    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: kadepEmail, password: "password123" }),
    });
    kadepToken = (await loginRes.json()).data.token;
  });

  after(async () => {
    setAutoNotifyTendikInTest(false);
    setTransporter(null);
    if (originalWhitelist === undefined) delete process.env.TENDIK_NOTIFICATION_EMAILS;
    else process.env.TENDIK_NOTIFICATION_EMAILS = originalWhitelist;

    try {
      const reqIds = [requestId, pendingRequestId].filter(Boolean);
      if (reqIds.length > 0) {
        await db.query("DELETE FROM approval_decisions WHERE request_id = ANY($1::int[])", [reqIds]);
        await db.query("DELETE FROM loan_requests WHERE request_id = ANY($1::int[])", [reqIds]);
      }
      if (itemId) await db.query("DELETE FROM items WHERE item_id = $1", [itemId]);
      if (categoryId) await db.query("DELETE FROM item_categories WHERE category_id = $1", [categoryId]);
      const userIds = [borrowerId, kadepId, activeTendikId, activeTendik2Id, inactiveTendikId].filter(Boolean);
      if (userIds.length > 0) {
        await db.query(
          "UPDATE users SET deleted_at = NOW(), is_active = FALSE WHERE user_id = ANY($1::int[])",
          [userIds]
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

  test("Pengajuan pending tidak memicu email (reason request_not_approved)", async () => {
    const result = await sendLoanApprovedNotificationToTendikNow({
      requestId: pendingRequestId,
      mailer: { async sendMail() { throw new Error("tidak boleh dipanggil"); } },
    });
    assert.equal(result.reason, "request_not_approved");
    assert.equal(result.sent, 0);
  });

  test("POST /api/loans/:id/approve merespons sukses dan email siap serah terima terkirim ke semua Tendik aktif", async () => {
    const sentMessages = [];
    setTransporter({
      async sendMail(mail) {
        await new Promise((resolve) => setTimeout(resolve, 30));
        sentMessages.push(mail);
        return { messageId: `mock-${sentMessages.length}@test.local` };
      },
    });
    setAutoNotifyTendikInTest(true);

    const res = await fetch(`${baseUrl}/api/loans/${requestId}/approve`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${kadepToken}` },
      body: JSON.stringify({}),
    });
    assert.equal(res.status, 200, await res.clone().text());

    await waitForTendikNotificationQueue();

    const mail1 = sentMessages.find((m) => m.to === tendikEmail);
    const mail2 = sentMessages.find((m) => m.to === tendik2Email);
    assert.ok(mail1, "Tendik aktif 1 harus menerima email");
    assert.ok(mail2, "Tendik aktif 2 harus menerima email");
    assert.equal(
      sentMessages.find((m) => m.to === inactiveTendikEmail),
      undefined,
      "Tendik nonaktif tidak boleh dikirimi email"
    );
    assert.equal(
      sentMessages.find((m) => m.to === kadepEmail),
      undefined,
      "Kadep tidak termasuk penerima email serah terima"
    );

    assert.match(mail1.html, /Disetujui oleh Kadep Penyetuju ST/);
    assert.match(mail1.html, /Mahasiswa Serah Terima/);
    assert.match(mail1.html, /2311522099/);
    assert.match(mail1.html, /Sastra Inggris/);
    assert.match(mail1.html, new RegExp(`Tripod Notif ${suffix}`));
    assert.match(mail1.html, /Durasi: 2 hari/);
    assert.match(mail1.html, new RegExp(`/tendik/serah-terima\\?request_id=${requestId}`));
    assert.match(mail1.html, /Proses Serah Terima/);

    const { rows: auditRows } = await db.query(
      `SELECT details FROM audit_logs WHERE action_type = 'notify_tendik_loan_approved' AND entity_id = $1`,
      [requestId]
    );
    assert.ok(auditRows.length >= 1, "Audit log notifikasi Tendik harus tercatat");
  });

  test("Background job melakukan retry hanya untuk Tendik yang gagal", async () => {
    setAutoNotifyTendikInTest(false);
    setTransporter(null);

    let attemptsTarget = 0;
    let attemptsOther = 0;
    const flakyMailer = {
      async sendMail(mail) {
        if (mail.to === tendikEmail) {
          attemptsTarget++;
          if (attemptsTarget === 1) throw new Error("Simulasi gangguan SMTP sementara");
        } else if (mail.to === tendik2Email) {
          attemptsOther++;
        }
        return { messageId: "retry-ok" };
      },
    };

    const enq = enqueueLoanApprovedNotification(requestId, {
      mailer: flakyMailer,
      maxAttempts: 2,
      retryDelayMs: 10,
    });
    assert.equal(enq.queued, true);

    await waitForTendikNotificationQueue();
    assert.equal(attemptsTarget, 2, "Harus mencoba ulang setelah percobaan pertama gagal");
    assert.equal(attemptsOther, 1, "Tendik yang sudah berhasil tidak dikirimi ulang");
  });

  test("TENDIK_NOTIFICATION_EMAILS membatasi penerima hanya ke email yang terdaftar", async () => {
    const sentTo = [];
    process.env.TENDIK_NOTIFICATION_EMAILS = ` ${tendik2Email.toUpperCase()} , tidak.ada@test.local`;
    try {
      const result = await sendLoanApprovedNotificationToTendikNow({
        requestId,
        mailer: {
          async sendMail(mail) {
            sentTo.push(mail.to);
            return { messageId: "whitelist-ok" };
          },
        },
      });
      assert.equal(result.sent, 1);
      assert.deepEqual(sentTo, [tendik2Email]);
    } finally {
      delete process.env.TENDIK_NOTIFICATION_EMAILS;
    }
  });

  test("sendLoanApprovedNotificationToTendikNow mengembalikan reason request_not_found untuk ID tidak ada", async () => {
    const result = await sendLoanApprovedNotificationToTendikNow({ requestId: 99999999 });
    assert.equal(result.reason, "request_not_found");
  });
});

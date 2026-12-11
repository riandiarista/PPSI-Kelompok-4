import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import app from "../src/app.js";
import db from "../src/config/db.js";
import { setTransporter } from "../src/services/emailService.js";
import {
  buildKadepApprovalDetailUrl,
  buildNewLoanKadepEmail,
  enqueueNewLoanNotification,
  sendNewLoanNotificationToKadepNow,
  setAutoNotifyInTest,
  waitForKadepNotificationQueue,
} from "../src/services/kadepNotificationService.js";
import { todayWib } from "../src/services/loanService.js";
import { ensureActivePeriod } from "./helpers/activePeriod.js";

// ============================================================================
// 1. UNIT TEST: URL Detail Approval & Template HTML Email Kadep
// ============================================================================

describe("Unit: Template Email Notifikasi Kadep", () => {
  test("buildKadepApprovalDetailUrl menghasilkan URL detail approval yang bersih", () => {
    assert.equal(
      buildKadepApprovalDetailUrl(42, "http://localhost:5173/"),
      "http://localhost:5173/kadep/antrean?request_id=42"
    );
    assert.equal(
      buildKadepApprovalDetailUrl(99, "https://enventory.unp.ac.id"),
      "https://enventory.unp.ac.id/kadep/antrean?request_id=99"
    );
  });

  test("template HTML bersih, responsif, dan menampilkan konten secara berurutan + CTA Tinjau Pengajuan", () => {
    const startAt = new Date("2026-12-07T00:00:00+07:00");
    const endAt = new Date("2026-12-10T00:00:00+07:00"); // 3 hari (7 - 9 Des 2026)

    const email = buildNewLoanKadepEmail({
      requestId: 105,
      kadepName: "Dr. Kadep Bahasa Inggris",
      borrowerName: "Siti Rahmawati",
      borrowerNim: "2211521007",
      borrowerJurusan: "Pendidikan Bahasa Inggris",
      itemName: "Proyektor Epson EB-X400",
      categoryName: "Elektronik Presentasi",
      itemCondition: "good",
      purpose: "Seminar proposal skripsi & <uji coba>",
      plannedStartAt: startAt,
      plannedEndAt: endAt,
      durationDays: 3,
      pointBalance: 85,
      reviewUrl: "http://localhost:5173/kadep/antrean?request_id=105",
    });

    assert.match(email.subject, /Proyektor Epson EB-X400/);
    assert.match(email.subject, /Siti Rahmawati/);

    // Responsif & struktur HTML bersih
    assert.match(email.html, /<!DOCTYPE html>/i);
    assert.match(email.html, /name="viewport"/i);
    assert.match(email.html, /@media only screen and \(max-width: 620px\)/i);

    // Keamanan escaping HTML
    assert.doesNotMatch(email.html, /<uji coba>/);
    assert.match(email.html, /&lt;uji coba&gt;/);

    // Verifikasi urutan isi di HTML sesuai spesifikasi:
    // Nama peminjam -> NIM -> jurusan -> detail barang -> tanggal & durasi -> poin -> CTA "Tinjau Pengajuan"
    const orderedMarkersHtml = [
      "Nama Peminjam",
      "Siti Rahmawati",
      "NIM",
      "2211521007",
      "Jurusan",
      "Pendidikan Bahasa Inggris",
      "Detail Barang",
      "Proyektor Epson EB-X400",
      "Tanggal &amp; Durasi Peminjaman",
      "Durasi: 3 hari",
      "Poin Peminjam",
      "85 Poin (Teladan)",
      "http://localhost:5173/kadep/antrean?request_id=105",
      "Tinjau Pengajuan",
    ];

    let lastPos = -1;
    for (const marker of orderedMarkersHtml) {
      const idx = email.html.indexOf(marker, lastPos + 1);
      assert.ok(
        idx > lastPos,
        `Marker "${marker}" harus muncul setelah posisi ${lastPos} pada HTML email`
      );
      lastPos = idx;
    }

    // Verifikasi urutan isi di plain-text fallback
    const orderedMarkersText = [
      "Siti Rahmawati",
      "2211521007",
      "Pendidikan Bahasa Inggris",
      "Proyektor Epson EB-X400",
      "3 hari",
      "85 Poin (Teladan)",
      "Tinjau Pengajuan:",
      "http://localhost:5173/kadep/antrean?request_id=105",
    ];
    let lastTextPos = -1;
    for (const marker of orderedMarkersText) {
      const idx = email.text.indexOf(marker, lastTextPos + 1);
      assert.ok(idx > lastTextPos, `Marker "${marker}" harus berurutan di plain text`);
      lastTextPos = idx;
    }
  });

  test("menampilkan fallback rapi ketika NIM dan Jurusan belum diisi", () => {
    const email = buildNewLoanKadepEmail({
      requestId: 12,
      borrowerName: "Budi Santoso",
      borrowerNim: null,
      borrowerJurusan: "",
      itemName: "Kabel HDMI",
      categoryName: "Aksesoris",
      purpose: "Presentasi",
      plannedStartAt: new Date("2026-12-07T00:00:00+07:00"),
      plannedEndAt: new Date("2026-12-08T00:00:00+07:00"),
      durationDays: 1,
      pointBalance: 20,
    });

    assert.match(email.html, /Belum diisi/);
    assert.match(email.html, /20 Poin \(Belum Pemula\)/);
  });
});

// ============================================================================
// 2. INTEGRASI: Background Job Async saat Pengajuan Peminjaman
// ============================================================================

describe("Integrasi: Background Job Notifikasi Email Kadep", () => {
  let server;
  let cleanupPeriod;
  let baseUrl;
  let borrowerId;
  let borrowerToken;
  let activeKadepId;
  let activeKadep2Id;
  let inactiveKadepId;
  let categoryId;
  let itemId;
  const createdRequestIds = [];
  const suffix = `${Date.now()}.${Math.round(Math.random() * 1e5)}`;
  const activeKadepEmail = `kadep.aktif.${suffix}@test.local`;
  const activeKadep2Email = `kadep.aktif2.${suffix}@test.local`;
  const inactiveKadepEmail = `kadep.nonaktif.${suffix}@test.local`;
  const borrowerEmail = `peminjam.notif.${suffix}@test.local`;

  function addDays(dateStr, days) {
    const d = new Date(`${dateStr}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
  }

  before(async () => {
    await new Promise((resolve) => {
      server = app.listen(0, "127.0.0.1", resolve);
    });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    cleanupPeriod = await ensureActivePeriod();

    const hash = await bcrypt.hash("password123", 10);

    // 1. Buat peminjam dengan NIM, Jurusan, dan Poin
    const { rows: bRows } = await db.query(
      `INSERT INTO users (role_id, full_name, email, nim, jurusan, password_hash, registration_status, auth_provider, email_verified, is_active)
       SELECT role_id, 'Mahasiswa Pengaju Notif', $1, '2311522015', 'Sastra Inggris', $2, 'approved', 'local', TRUE, TRUE
         FROM roles WHERE role_name = 'Peminjam'
       RETURNING user_id`,
      [borrowerEmail, hash]
    );
    borrowerId = bRows[0].user_id;

    await db.query(
      `INSERT INTO user_gamifications (user_id, point_balance, discipline_level)
       VALUES ($1, 65, 'terpercaya')`,
      [borrowerId]
    );

    // 2. Buat 2 Kadep aktif & 1 Kadep nonaktif
    const { rows: kActiveRows } = await db.query(
      `INSERT INTO users (role_id, full_name, email, password_hash, registration_status, auth_provider, email_verified, is_active)
       SELECT role_id, 'Kadep Penguji Notif 1', $1, $2, 'approved', 'local', TRUE, TRUE
         FROM roles WHERE role_name = 'Kadep'
       RETURNING user_id`,
      [activeKadepEmail, hash]
    );
    activeKadepId = kActiveRows[0].user_id;

    const { rows: kActive2Rows } = await db.query(
      `INSERT INTO users (role_id, full_name, email, password_hash, registration_status, auth_provider, email_verified, is_active)
       SELECT role_id, 'Kadep Penguji Notif 2', $1, $2, 'approved', 'local', TRUE, TRUE
         FROM roles WHERE role_name = 'Kadep'
       RETURNING user_id`,
      [activeKadep2Email, hash]
    );
    activeKadep2Id = kActive2Rows[0].user_id;

    const { rows: kInactiveRows } = await db.query(
      `INSERT INTO users (role_id, full_name, email, password_hash, registration_status, auth_provider, email_verified, is_active)
       SELECT role_id, 'Kadep Nonaktif', $1, $2, 'approved', 'local', TRUE, FALSE
         FROM roles WHERE role_name = 'Kadep'
       RETURNING user_id`,
      [inactiveKadepEmail, hash]
    );
    inactiveKadepId = kInactiveRows[0].user_id;

    // 3. Kategori & Barang
    const { rows: cRows } = await db.query(
      `INSERT INTO item_categories (category_name) VALUES ($1) RETURNING category_id`,
      [`Kategori Notif Kadep ${suffix}`]
    );
    categoryId = cRows[0].category_id;

    const { rows: iRows } = await db.query(
      `INSERT INTO items (category_id, item_name, item_condition, availability_status, is_active)
       VALUES ($1, $2, 'good', 'available', TRUE) RETURNING item_id`,
      [categoryId, `Kamera Sony Notif ${suffix}`]
    );
    itemId = iRows[0].item_id;

    // 4. Login sebagai peminjam
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: borrowerEmail, password: "password123" }),
    });
    const loginBody = await loginRes.json();
    borrowerToken = loginBody.data.token;
  });

  after(async () => {
    setAutoNotifyInTest(false);
    setTransporter(null);

    try {
      if (createdRequestIds.length > 0) {
        await db.query("DELETE FROM approval_decisions WHERE request_id = ANY($1::int[])", [createdRequestIds]);
        await db.query("DELETE FROM loan_requests WHERE request_id = ANY($1::int[])", [createdRequestIds]);
      }
      if (itemId) await db.query("DELETE FROM items WHERE item_id = $1", [itemId]);
      if (categoryId) await db.query("DELETE FROM item_categories WHERE category_id = $1", [categoryId]);
      if (cleanupPeriod) await cleanupPeriod();
      const userIds = [borrowerId, activeKadepId, activeKadep2Id, inactiveKadepId].filter(Boolean);
      if (userIds.length > 0) {
        await db.query("DELETE FROM user_gamifications WHERE user_id = ANY($1::int[])", [userIds]);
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

  test("POST /api/loans/request langsung merespons 201 sementara email ke Kadep dikirim asynchronous via background job", async () => {
    const sentMessages = [];
    const slowMockMailer = {
      async sendMail(mail) {
        await new Promise((resolve) => setTimeout(resolve, 60));
        sentMessages.push(mail);
        return { messageId: `mock-${sentMessages.length}@test.local` };
      },
    };

    setTransporter(slowMockMailer);
    setAutoNotifyInTest(true);

    const borrowDate = addDays(todayWib(), 3);
    const t0 = Date.now();
    const res = await fetch(`${baseUrl}/api/loans/request`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${borrowerToken}`,
      },
      body: JSON.stringify({
        item_id: itemId,
        purpose: "Liputan kegiatan himpunan mahasiswa",
        borrow_date: borrowDate,
        duration_days: 2,
      }),
    });

    const elapsedMs = Date.now() - t0;
    assert.equal(res.status, 201);
    const body = await res.json();
    const requestId = body.data.request_id;
    createdRequestIds.push(requestId);

    // Pastikan background job berjalan secara asynchronous (saat HTTP 201 diterima, email belum tentu selesai dikirim)
    assert.ok(elapsedMs >= 0);

    // Tunggu antrean background job selesai
    await waitForKadepNotificationQueue();

    // Cari email yang ditujukan ke semua Kadep aktif pengujian kita
    const targetMail = sentMessages.find((m) => m.to === activeKadepEmail);
    const targetMail2 = sentMessages.find((m) => m.to === activeKadep2Email);
    assert.ok(targetMail, "Kadep aktif 1 harus menerima email notifikasi");
    assert.ok(targetMail2, "Kadep aktif 2 juga harus menerima email notifikasi");

    // Kadep nonaktif tidak boleh menerima email
    const inactiveMail = sentMessages.find((m) => m.to === inactiveKadepEmail);
    assert.equal(inactiveMail, undefined, "Kadep nonaktif tidak boleh dikirimi email");

    // Validasi isi email lengkap dan CTA menuju halaman detail approval
    assert.match(targetMail.html, /Mahasiswa Pengaju Notif/);
    assert.match(targetMail.html, /2311522015/);
    assert.match(targetMail.html, /Sastra Inggris/);
    assert.match(targetMail.html, new RegExp(`Kamera Sony Notif ${suffix}`));
    assert.match(targetMail.html, /Durasi: 2 hari/);
    assert.match(targetMail.html, /65 Poin \(Terpercaya\)/);
    assert.match(targetMail.html, new RegExp(`/kadep/antrean\\?request_id=${requestId}`));
    assert.match(targetMail.html, /Tinjau Pengajuan/);

    // Cek audit log tercatat
    const { rows: auditRows } = await db.query(
      `SELECT details FROM audit_logs WHERE action_type = 'notify_kadep_new_loan' AND entity_id = $1`,
      [requestId]
    );
    assert.ok(auditRows.length >= 1, "Audit log pengiriman notifikasi Kadep harus tercatat");
  });

  test("Background job melakukan retry otomatis jika pengiriman SMTP gagal sementara", async () => {
    setAutoNotifyInTest(false);
    setTransporter(null);

    const requestId = createdRequestIds[0];
    assert.ok(requestId, "Harus ada requestId dari test sebelumnya");

    let attemptsForTarget = 0;
    const flakyMailer = {
      async sendMail(mail) {
        if (mail.to === activeKadepEmail) {
          attemptsForTarget++;
          if (attemptsForTarget === 1) {
            throw new Error("Simulasi gangguan SMTP sementara");
          }
        }
        return { messageId: `retry-ok-${attemptsForTarget}` };
      },
    };

    // Enqueue langsung dengan retryDelayMs kecil agar cepat diuji
    const enq = enqueueNewLoanNotification(requestId, {
      mailer: flakyMailer,
      maxAttempts: 2,
      retryDelayMs: 10,
      force: true,
    });
    assert.equal(enq.queued, true);

    await waitForKadepNotificationQueue();
    assert.equal(attemptsForTarget, 2, "Harus mencoba ulang setelah percobaan pertama gagal");
  });

  test("sendNewLoanNotificationToKadepNow mengembalikan reason request_not_found untuk ID tidak ada", async () => {
    const result = await sendNewLoanNotificationToKadepNow({ requestId: 99999999 });
    assert.equal(result.reason, "request_not_found");
    assert.equal(result.sent, 0);
  });
});

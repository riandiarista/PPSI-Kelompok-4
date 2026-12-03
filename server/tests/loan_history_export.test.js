import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import ExcelJS from "exceljs";
import app from "../src/app.js";
import db from "../src/config/db.js";
import { filterAndSortLoanHistory } from "../src/services/loanExcelService.js";

describe("Unit: Filter & urutan ekspor riwayat peminjaman", () => {
  const loans = [
    { loan_id: 1, item_name: "Proyektor", borrower_name: "Zaki", late_days: 0, return_condition: "good", returned_at: "2026-11-01" },
    { loan_id: 2, item_name: "Kamera", borrower_name: "Ani", late_days: 3, return_condition: "minor_damage", returned_at: "2026-11-05" },
    { loan_id: 3, item_name: "Kamera", borrower_name: "Budi", late_days: 0, return_condition: "good", returned_at: "2026-11-09" },
  ];

  test("tanpa filter, diurutkan per barang lalu tanggal kembali terbaru", () => {
    assert.deepEqual(filterAndSortLoanHistory([...loans]).map((l) => l.loan_id), [3, 2, 1]);
  });

  test("diurutkan per peminjam", () => {
    assert.deepEqual(filterAndSortLoanHistory([...loans], { groupBy: "borrower" }).map((l) => l.loan_id), [2, 3, 1]);
  });

  test("filter terlambat, tepat waktu, dan kondisi", () => {
    assert.deepEqual(filterAndSortLoanHistory([...loans], { punctuality: "late" }).map((l) => l.loan_id), [2]);
    assert.deepEqual(filterAndSortLoanHistory([...loans], { punctuality: "on_time" }).map((l) => l.loan_id), [3, 1]);
    assert.deepEqual(filterAndSortLoanHistory([...loans], { condition: "damaged" }).map((l) => l.loan_id), [2]);
    assert.deepEqual(
      filterAndSortLoanHistory([...loans], { punctuality: "on_time", condition: "good" }).map((l) => l.loan_id),
      [3, 1]
    );
  });
});

describe("Integrasi: GET /api/loans/history/export", () => {
  let server;
  let baseUrl;
  const tokens = {};
  const userIds = [];
  const suffix = `${Date.now()}${Math.round(Math.random() * 1e5)}`;

  before(async () => {
    await new Promise((resolve) => {
      server = app.listen(0, "127.0.0.1", resolve);
    });
    baseUrl = `http://127.0.0.1:${server.address().port}`;

    const hash = await bcrypt.hash("password123", 10);
    for (const role of ["Tendik", "Kadep", "Peminjam"]) {
      const email = `${role.toLowerCase()}.histexp.${suffix}@test.local`;
      const { rows } = await db.query(
        `INSERT INTO users (role_id, full_name, email, password_hash, registration_status, auth_provider, email_verified, is_active)
         SELECT role_id, $2, $3, $4, 'approved', 'local', TRUE, TRUE FROM roles WHERE role_name = $1
         RETURNING user_id`,
        [role, `${role} Ekspor Riwayat`, email, hash]
      );
      userIds.push(rows[0].user_id);
      const res = await fetch(`${baseUrl}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password: "password123" }),
      });
      tokens[role] = (await res.json()).data.token;
    }
  });

  after(async () => {
    try {
      await db.query("UPDATE users SET deleted_at = NOW(), is_active = FALSE WHERE user_id = ANY($1::int[])", [userIds]);
    } finally {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
      await db.end();
    }
  });

  test("Peminjam ditolak (403)", async () => {
    const res = await fetch(`${baseUrl}/api/loans/history/export`, {
      headers: { Authorization: `Bearer ${tokens.Peminjam}` },
    });
    assert.equal(res.status, 403);
  });

  test("Filter tidak valid ditolak (400)", async () => {
    const res = await fetch(`${baseUrl}/api/loans/history/export?punctuality=kadang`, {
      headers: { Authorization: `Bearer ${tokens.Tendik}` },
    });
    assert.equal(res.status, 400);
  });

  test("Tendik & Kadep mendapat file berisi Ringkasan + Riwayat yang sesuai data riwayat", async () => {
    for (const role of ["Tendik", "Kadep"]) {
      const headers = { Authorization: `Bearer ${tokens[role]}` };

      const history = await (await fetch(`${baseUrl}/api/loans/history`, { headers })).json();
      const expectedLate = history.data.filter((l) => Number(l.late_days) > 0).length;

      const res = await fetch(`${baseUrl}/api/loans/history/export?punctuality=late&group_by=borrower`, { headers });
      assert.equal(res.status, 200);
      assert.match(res.headers.get("content-disposition"), /riwayat-peminjaman-\d{4}-\d{2}-\d{2}\.xlsx/);

      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(Buffer.from(await res.arrayBuffer()));
      const ringkasan = wb.getWorksheet("Ringkasan");
      const riwayat = wb.getWorksheet("Riwayat Peminjaman");
      assert.ok(ringkasan && riwayat);

      assert.match(String(ringkasan.getCell("B4").value), new RegExp(`\\(${role}\\)`));
      assert.match(String(ringkasan.getCell("B5").value), /Ketepatan: Terlambat/);
      assert.equal(ringkasan.getCell("B6").value, expectedLate);

      assert.equal(riwayat.getRow(1).getCell(3).value, "Nama Barang");
      assert.equal(riwayat.rowCount - 1, expectedLate, "Jumlah baris = jumlah pinjaman terlambat");
      for (let r = 2; r <= riwayat.rowCount; r++) {
        assert.equal(riwayat.getRow(r).getCell(10).value, "Terlambat");
      }
    }
  });
});

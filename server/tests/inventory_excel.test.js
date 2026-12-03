import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import ExcelJS from "exceljs";
import app from "../src/app.js";
import db from "../src/config/db.js";
import { parseInventoryWorkbook } from "../src/services/inventoryExcelService.js";

async function workbookBuffer(build) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Sheet1");
  build(ws);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

// File bergaya pengadaan FBS: judul di atas, header di baris 10, tiap barang di-merge 2 baris
async function fbsStyleBuffer(names) {
  return workbookBuffer((ws) => {
    ws.getCell("A1").value = "DAFTAR BARANG PEMBELIAN (PENGADAAN) 2026";
    ws.getCell("A3").value = "Status Kirim";
    ws.getRow(10).values = ["No", "Uraian Barang", "Deskripsi/Spesifikasi", "Vol", "Satuan", "Kode Barang"];
    names.forEach((name, i) => {
      const r = 11 + i * 2;
      ws.getRow(r).values = [i + 1, name, "Spesifikasi panjang", 10, "unit", "3050201003"];
      for (const col of ["A", "B", "C", "D", "E", "F"]) ws.mergeCells(`${col}${r}:${col}${r + 1}`);
    });
  });
}

describe("Unit: Parser Excel Inventaris", () => {
  test("mengenali header 'Uraian Barang' di tengah sheet dan tidak menggandakan baris merge", async () => {
    const parsed = await parseInventoryWorkbook(await fbsStyleBuffer(["Kursi", "Meja Dosen", "Printer"]));
    assert.equal(parsed.headerRow, 10);
    assert.deepEqual(parsed.recognizedColumns, ["item_name"]);
    assert.deepEqual(parsed.rows.map((r) => r.item_name), ["Kursi", "Meja Dosen", "Printer"]);
  });

  test("menolak file tanpa kolom Nama Barang", async () => {
    const buf = await workbookBuffer((ws) => {
      ws.getRow(1).values = ["Kode", "Jumlah"];
      ws.getRow(2).values = ["A1", 3];
    });
    await assert.rejects(parseInventoryWorkbook(buf), /Nama Barang/);
  });

  test("menolak file yang bukan Excel", async () => {
    await assert.rejects(parseInventoryWorkbook(Buffer.from("bukan excel")), /tidak dapat dibaca/);
  });
});

describe("Integrasi: Ekspor & Impor Excel Inventaris", () => {
  let server;
  let baseUrl;
  let tendikId;
  let peminjamId;
  let tendikToken;
  let peminjamToken;
  let categoryId;
  const createdItemIds = [];
  const createdCategoryNames = [];
  const suffix = `${Date.now()}${Math.round(Math.random() * 1e5)}`;
  const categoryName = `Kategori Excel ${suffix}`;
  const newCategoryName = `Kategori Baru Excel ${suffix}`;

  async function createUser(role, email, hash) {
    const { rows } = await db.query(
      `INSERT INTO users (role_id, full_name, email, password_hash, registration_status, auth_provider, email_verified, is_active)
       SELECT role_id, $2, $3, $4, 'approved', 'local', TRUE, TRUE FROM roles WHERE role_name = $1
       RETURNING user_id`,
      [role, `${role} Excel`, email, hash]
    );
    return rows[0].user_id;
  }

  async function login(email) {
    const res = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password: "password123" }),
    });
    return (await res.json()).data.token;
  }

  async function postImport(buffer, fields = {}, token = tendikToken) {
    const form = new FormData();
    form.append(
      "file",
      new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }),
      "data.xlsx"
    );
    for (const [k, v] of Object.entries(fields)) form.append(k, String(v));
    const res = await fetch(`${baseUrl}/api/inventory/import`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: form,
    });
    return { status: res.status, body: await res.json() };
  }

  before(async () => {
    await new Promise((resolve) => {
      server = app.listen(0, "127.0.0.1", resolve);
    });
    baseUrl = `http://127.0.0.1:${server.address().port}`;

    const hash = await bcrypt.hash("password123", 10);
    const tendikEmail = `tendik.excel.${suffix}@test.local`;
    const peminjamEmail = `peminjam.excel.${suffix}@test.local`;
    tendikId = await createUser("Tendik", tendikEmail, hash);
    peminjamId = await createUser("Peminjam", peminjamEmail, hash);

    const { rows } = await db.query(
      "INSERT INTO item_categories (category_name) VALUES ($1) RETURNING category_id",
      [categoryName]
    );
    categoryId = rows[0].category_id;
    createdCategoryNames.push(categoryName, newCategoryName);

    tendikToken = await login(tendikEmail);
    peminjamToken = await login(peminjamEmail);
  });

  after(async () => {
    try {
      const { rows } = await db.query(
        `SELECT i.item_id FROM items i JOIN item_categories c ON c.category_id = i.category_id
          WHERE c.category_name = ANY($1::text[])`,
        [createdCategoryNames]
      );
      const ids = [...new Set([...createdItemIds, ...rows.map((r) => r.item_id)])];
      if (ids.length) await db.query("DELETE FROM items WHERE item_id = ANY($1::int[])", [ids]);
      await db.query("DELETE FROM item_categories WHERE category_name = ANY($1::text[])", [createdCategoryNames]);
      await db.query("UPDATE users SET deleted_at = NOW(), is_active = FALSE WHERE user_id = ANY($1::int[])", [
        [tendikId, peminjamId].filter(Boolean),
      ]);
    } finally {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
      await db.end();
    }
  });

  test("Peminjam tidak boleh mengekspor atau mengimpor", async () => {
    const exp = await fetch(`${baseUrl}/api/inventory/items/export`, {
      headers: { Authorization: `Bearer ${peminjamToken}` },
    });
    assert.equal(exp.status, 403);
    const imp = await postImport(await fbsStyleBuffer(["Kursi"]), {}, peminjamToken);
    assert.equal(imp.status, 403);
  });

  test("Template impor dapat diunduh dan bisa dibaca kembali oleh parser", async () => {
    const res = await fetch(`${baseUrl}/api/inventory/import/template`, {
      headers: { Authorization: `Bearer ${tendikToken}` },
    });
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-disposition"), /template-impor-inventaris\.xlsx/);
    const parsed = await parseInventoryWorkbook(Buffer.from(await res.arrayBuffer()));
    assert.deepEqual(parsed.recognizedColumns.sort(), [
      "availability_status",
      "category_name",
      "is_active",
      "item_condition",
      "item_name",
    ]);
    assert.equal(parsed.rows.length, 1, "Template berisi 1 baris contoh");
  });

  test("Impor: periksa dulu (dry run) tidak menyimpan, lalu simpan hanya baris valid", async () => {
    const buf = await workbookBuffer((ws) => {
      ws.getRow(1).values = ["Nama Barang *", "Kategori", "Kondisi Fisik", "Status Operasional", "Aktif di Katalog"];
      ws.addRow([`Proyektor Excel ${suffix}`, "", "Baik", "Tersedia", "Ya"]); // kategori default
      ws.addRow([`Speaker Excel ${suffix}`, newCategoryName, "Rusak Ringan", "Perbaikan", "Tidak"]); // kategori baru
      ws.addRow([`Kamera Excel ${suffix}`, categoryName, "Hancur", "", ""]); // kondisi tidak valid
      ws.addRow([`Laptop Excel ${suffix}`, categoryName, "", "Dipinjam", ""]); // status borrowed ditolak
      ws.addRow(["", categoryName, "", "", ""]); // nama kosong
    });

    const dry = await postImport(buf, { default_category_id: categoryId, dry_run: true });
    assert.equal(dry.status, 200, JSON.stringify(dry.body));
    assert.deepEqual(
      { ready: dry.body.data.summary.ready, errors: dry.body.data.summary.errors },
      { ready: 2, errors: 3 }
    );
    assert.deepEqual(dry.body.data.summary.new_categories, [newCategoryName]);

    const { rows: none } = await db.query("SELECT 1 FROM items WHERE item_name LIKE $1", [`%Excel ${suffix}`]);
    assert.equal(none.length, 0, "Dry run tidak boleh menyimpan data");

    const real = await postImport(buf, { default_category_id: categoryId, dry_run: false });
    assert.equal(real.status, 201, JSON.stringify(real.body));
    assert.equal(real.body.data.imported, 2);
    createdItemIds.push(...real.body.data.item_ids);

    const { rows } = await db.query(
      `SELECT i.item_name, c.category_name, i.item_condition, i.availability_status, i.is_active
         FROM items i JOIN item_categories c ON c.category_id = i.category_id
        WHERE i.item_id = ANY($1::int[]) ORDER BY i.item_id`,
      [real.body.data.item_ids]
    );
    assert.deepEqual(rows, [
      {
        item_name: `Proyektor Excel ${suffix}`,
        category_name: categoryName,
        item_condition: "good",
        availability_status: "available",
        is_active: true,
      },
      {
        item_name: `Speaker Excel ${suffix}`,
        category_name: newCategoryName,
        item_condition: "minor_damage",
        availability_status: "maintenance",
        is_active: false,
      },
    ]);

    // Impor ulang file yang sama: barang yang sudah ada dilewati
    const again = await postImport(buf, { default_category_id: categoryId, dry_run: false });
    assert.equal(again.body.data.imported, 0);
    assert.equal(again.body.data.summary.skipped, 2);
  });

  test("Impor file bergaya FBS memakai kategori default", async () => {
    const res = await postImport(await fbsStyleBuffer([`Kursi FBS ${suffix}`, `Meja FBS ${suffix}`]), {
      default_category_id: categoryId,
      dry_run: false,
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.data.imported, 2);
    createdItemIds.push(...res.body.data.item_ids);
  });

  test("Ekspor mengikuti filter dan berisi kolom sesuai database", async () => {
    const res = await fetch(`${baseUrl}/api/inventory/items/export?category_id=${categoryId}`, {
      headers: { Authorization: `Bearer ${tendikToken}` },
    });
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type"), /spreadsheetml/);

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(await res.arrayBuffer()));
    const ws = wb.getWorksheet("Data Inventaris");
    assert.deepEqual(ws.getRow(4).values.slice(1), [
      "No",
      "ID Barang",
      "Nama Barang",
      "Kategori",
      "Kondisi Fisik",
      "Status Operasional",
      "Aktif di Katalog",
      "Terakhir Diperbarui",
    ]);

    const names = [];
    for (let r = 5; r <= ws.rowCount; r++) names.push(ws.getRow(r).getCell(3).value);
    assert.deepEqual(names.sort(), [`Kursi FBS ${suffix}`, `Meja FBS ${suffix}`, `Proyektor Excel ${suffix}`].sort());

    // File ekspor bisa langsung diimpor kembali (semua dilewati karena sudah ada)
    const reimport = await postImport(Buffer.from(await (await fetch(`${baseUrl}/api/inventory/items/export?category_id=${categoryId}`, {
      headers: { Authorization: `Bearer ${tendikToken}` },
    })).arrayBuffer()), { dry_run: true });
    assert.equal(reimport.body.data.summary.skipped, 3);
    assert.equal(reimport.body.data.summary.ready, 0);
  });

  test("Laporan inventaris bisa diekspor Tendik & Kadep, berisi Ringkasan + Daftar Barang sesuai filter", async () => {
    const hash = await bcrypt.hash("password123", 10);
    const kadepEmail = `kadep.excel.${suffix}@test.local`;
    const kadepId = await createUser("Kadep", kadepEmail, hash);
    try {
      const kadepToken = await login(kadepEmail);
      const search = `Excel ${suffix}`;

      const forbidden = await fetch(`${baseUrl}/api/inventory/report/export`, {
        headers: { Authorization: `Bearer ${peminjamToken}` },
      });
      assert.equal(forbidden.status, 403, "Peminjam tidak boleh mengekspor laporan");

      for (const token of [tendikToken, kadepToken]) {
        const res = await fetch(
          `${baseUrl}/api/inventory/report/export?search=${encodeURIComponent(search)}&availability_status=maintenance`,
          { headers: { Authorization: `Bearer ${token}` } }
        );
        assert.equal(res.status, 200);
        assert.match(res.headers.get("content-disposition"), /laporan-inventaris-\d{4}-\d{2}-\d{2}\.xlsx/);

        const wb = new ExcelJS.Workbook();
        await wb.xlsx.load(Buffer.from(await res.arrayBuffer()));
        const ringkasan = wb.getWorksheet("Ringkasan");
        const daftar = wb.getWorksheet("Daftar Barang");
        assert.ok(ringkasan && daftar);
        assert.match(String(ringkasan.getCell("B5").value), /Status: Perbaikan/);
        assert.match(String(ringkasan.getCell("B5").value), new RegExp(`Pencarian: "${search}"`));

        // Hanya "Speaker" (status Perbaikan) yang cocok dengan filter
        assert.equal(daftar.rowCount, 2);
        assert.equal(daftar.getRow(2).getCell(3).value, `Speaker Excel ${suffix}`);
        assert.equal(daftar.getRow(2).getCell(6).value, "Perbaikan");
      }
    } finally {
      await db.query("UPDATE users SET deleted_at = NOW(), is_active = FALSE WHERE user_id = $1", [kadepId]);
    }
  });

  test("File selain .xlsx ditolak", async () => {
    const form = new FormData();
    form.append("file", new Blob(["a,b"], { type: "text/csv" }), "data.csv");
    const res = await fetch(`${baseUrl}/api/inventory/import`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tendikToken}` },
      body: form,
    });
    assert.equal(res.status, 400);
    assert.match((await res.json()).message, /\.xlsx/);
  });
});

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import app from "../src/app.js";
import db from "../src/config/db.js";

let server;
let baseUrl;

before(async () => {
  await new Promise((resolve) => {
    server = app.listen(0, "127.0.0.1", resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await db.end();
});

// Helper HTTP Request
async function req(path, options = {}) {
  const headers = { "Content-Type": "application/json", ...(options.headers || {}) };
  const res = await fetch(`${baseUrl}${path}`, {
    method: options.method || "GET",
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await res.json().catch(() => null);
  return { status: res.status, ok: res.ok, data };
}

// Helper Auth Token
async function getAuthToken(email, password = "password123") {
  const res = await req("/api/auth/login", {
    method: "POST",
    body: { email, password },
  });
  return res.data?.data?.token;
}

test("Modul Inventaris: Otorisasi & CRUD Kategori dan Barang", async () => {
  const tendikToken = await getAuthToken("tendik@demo.test");
  const peminjamToken = await getAuthToken("peminjam@demo.test");

  assert.ok(tendikToken, "Tendik token harus valid");
  assert.ok(peminjamToken, "Peminjam token harus valid");

  // 1. Peminjam TIDAK BOLEH menambah kategori (403 Forbidden)
  const forbiddenCatRes = await req("/api/inventory/categories", {
    method: "POST",
    headers: { Authorization: `Bearer ${peminjamToken}` },
    body: { category_name: "Kategori Dilarang" },
  });
  assert.equal(forbiddenCatRes.status, 403, "Peminjam harus ditolak (403) saat membuat kategori");

  // 2. Tendik BERHASIL menambah kategori baru
  const uniqueCategoryName = `Elektronik Lab ${Date.now()}`;
  const createCatRes = await req("/api/inventory/categories", {
    method: "POST",
    headers: { Authorization: `Bearer ${tendikToken}` },
    body: { category_name: uniqueCategoryName },
  });
  assert.equal(createCatRes.status, 201, "Tendik harus berhasil membuat kategori baru");
  assert.ok(createCatRes.data.data.category_id);
  const categoryId = createCatRes.data.data.category_id;

  // 3. Tendik membuat barang baru dengan pemisahan kondisi fisik dan status operasional
  const itemName = `Proyektor Epson ${Date.now()}`;
  const createItemRes = await req("/api/inventory/items", {
    method: "POST",
    headers: { Authorization: `Bearer ${tendikToken}` },
    body: {
      category_id: categoryId,
      item_name: itemName,
      item_condition: "good", // Kondisi fisik: Baik
      availability_status: "available", // Status operasional: Tersedia
    },
  });
  assert.equal(createItemRes.status, 201, "Tendik harus berhasil menambahkan barang baru");
  assert.equal(createItemRes.data.data.item_condition, "good");
  assert.equal(createItemRes.data.data.availability_status, "available");
  assert.equal(createItemRes.data.data.is_active, true);
  const itemId = createItemRes.data.data.item_id;

  // 4. Tendik memperbarui data barang (misal kondisi fisik menjadi rusak ringan)
  const updateItemRes = await req(`/api/inventory/items/${itemId}`, {
    method: "PUT",
    headers: { Authorization: `Bearer ${tendikToken}` },
    body: {
      category_id: categoryId,
      item_name: `${itemName} (Revisi)`,
      item_condition: "minor_damage",
      availability_status: "maintenance",
    },
  });
  assert.equal(updateItemRes.status, 200, "Tendik harus berhasil mengubah data barang");
  assert.equal(updateItemRes.data.data.item_condition, "minor_damage");
  assert.equal(updateItemRes.data.data.availability_status, "maintenance");

  // 5. ATURAN BISNIS: Barang yang sedang 'borrowed' DILARANG KERAS untuk diedit maupun dinonaktifkan
  // Kita simulasikan status barang diubah ke 'borrowed'
  await db.query(
    "UPDATE items SET availability_status = 'borrowed' WHERE item_id = $1",
    [itemId]
  );

  const editBorrowedRes = await req(`/api/inventory/items/${itemId}`, {
    method: "PUT",
    headers: { Authorization: `Bearer ${tendikToken}` },
    body: {
      category_id: categoryId,
      item_name: `${itemName} (Edit Saat Dipinjam)`,
      item_condition: "good",
      availability_status: "borrowed",
    },
  });
  assert.equal(
    editBorrowedRes.status,
    400,
    "Edit barang yang sedang berstatus 'borrowed' harus ditolak (400)"
  );
  assert.match(
    editBorrowedRes.data.message,
    /tidak dapat diedit/i,
    "Pesan error harus menjelaskan larangan edit barang yang sedang dipinjam"
  );

  const deactiveBorrowedRes = await req(`/api/inventory/items/${itemId}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${tendikToken}` },
    body: { is_active: false },
  });
  assert.equal(
    deactiveBorrowedRes.status,
    400,
    "Penonaktifan barang yang sedang berstatus 'borrowed' harus ditolak (400)"
  );
  assert.match(
    deactiveBorrowedRes.data.message,
    /dilarang keras/i,
    "Pesan error harus menjelaskan larangan penonaktifan barang yang sedang dipinjam"
  );

  // 6. Saat barang kembali berstatus selain 'borrowed' (misal available), penonaktifan berhasil (soft-delete)
  await db.query(
    "UPDATE items SET availability_status = 'available' WHERE item_id = $1",
    [itemId]
  );

  const deactiveRes = await req(`/api/inventory/items/${itemId}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${tendikToken}` },
    body: { is_active: false },
  });
  assert.equal(deactiveRes.status, 200, "Barang available harus bisa dinonaktifkan");
  assert.equal(deactiveRes.data.data.is_active, false);

  // 7. Pengaktifan kembali
  const reactiveRes = await req(`/api/inventory/items/${itemId}/status`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${tendikToken}` },
    body: { is_active: true },
  });
  assert.equal(reactiveRes.status, 200, "Barang harus bisa diaktifkan kembali");
  assert.equal(reactiveRes.data.data.is_active, true);

  // 8. Kategori yang masih memiliki barang DILARANG dihapus
  const deleteCatFailRes = await req(`/api/inventory/categories/${categoryId}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${tendikToken}` },
  });
  assert.equal(deleteCatFailRes.status, 400, "Kategori dengan barang tidak boleh dihapus");

  // 9. Periksa apakah audit log tercatat
  const { rows: logs } = await db.query(
    "SELECT action_type, entity_type, entity_id FROM audit_logs WHERE entity_id = $1 AND entity_type = 'item'",
    [itemId]
  );
  assert.ok(logs.length >= 3, "Harus ada minimal 3 log aktivitas untuk item ini (create, update, toggle)");
});

test("Modul Inventaris: Fitur Unggah Foto Barang Inventaris oleh Tendik", async () => {
  const tendikToken = await getAuthToken("tendik@demo.test");
  const peminjamToken = await getAuthToken("peminjam@demo.test");

  assert.ok(tendikToken, "Tendik token harus valid");
  assert.ok(peminjamToken, "Peminjam token harus valid");

  // 1. Upload tanpa login -> 401 Unauthorized
  const noAuthRes = await fetch(`${baseUrl}/api/inventory/upload`, {
    method: "POST",
  });
  assert.equal(noAuthRes.status, 401, "Upload tanpa login harus 401");

  // 2. Upload oleh Peminjam -> 403 Forbidden
  const formDataPeminjam = new FormData();
  formDataPeminjam.append(
    "image",
    new Blob(["fake-image-bytes"], { type: "image/png" }),
    "test-peminjam.png"
  );
  const forbiddenRes = await fetch(`${baseUrl}/api/inventory/upload`, {
    method: "POST",
    headers: { Authorization: `Bearer ${peminjamToken}` },
    body: formDataPeminjam,
  });
  assert.equal(forbiddenRes.status, 403, "Peminjam dilarang upload foto barang (403)");

  // 3. Upload tanpa melampirkan file -> 400 Bad Request
  const emptyForm = new FormData();
  const emptyRes = await fetch(`${baseUrl}/api/inventory/upload`, {
    method: "POST",
    headers: { Authorization: `Bearer ${tendikToken}` },
    body: emptyForm,
  });
  assert.equal(emptyRes.status, 400, "Upload tanpa file harus ditolak 400");

  // 4. Upload file tidak valid (misal text file) -> 400 Bad Request
  const badFileForm = new FormData();
  badFileForm.append(
    "image",
    new Blob(["ini bukan gambar"], { type: "text/plain" }),
    "document.txt"
  );
  const badFileRes = await fetch(`${baseUrl}/api/inventory/upload`, {
    method: "POST",
    headers: { Authorization: `Bearer ${tendikToken}` },
    body: badFileForm,
  });
  assert.equal(badFileRes.status, 400, "Format bukan gambar harus ditolak 400");
  const badFileData = await badFileRes.json();
  assert.match(badFileData.message, /format file tidak didukung/i);

  // 5. Tendik berhasil mengunggah foto gambar valid (PNG)
  const validFileForm = new FormData();
  // Buffer 1x1 pixel PNG
  const validPngBuffer = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    "base64"
  );
  validFileForm.append(
    "image",
    new Blob([validPngBuffer], { type: "image/png" }),
    "kamera-dslr-nikon.png"
  );

  const uploadRes = await fetch(`${baseUrl}/api/inventory/upload`, {
    method: "POST",
    headers: { Authorization: `Bearer ${tendikToken}` },
    body: validFileForm,
  });
  assert.equal(uploadRes.status, 200, "Upload foto oleh Tendik harus berhasil 200");
  const uploadData = await uploadRes.json();
  assert.equal(uploadData.success, true);
  assert.ok(uploadData.data?.image_url);
  assert.match(uploadData.data.image_url, /^\/api\/uploads\/items\/item-/);
  const uploadedImageUrl = uploadData.data.image_url;

  // 6. Buat barang baru dengan menyertakan image_url
  const { rows: categories } = await db.query("SELECT category_id FROM item_categories LIMIT 1");
  const catId = categories[0].category_id;
  const itemName = `Kamera DSLR D7500 ${Date.now()}`;

  const createItemWithImgRes = await req("/api/inventory/items", {
    method: "POST",
    headers: { Authorization: `Bearer ${tendikToken}` },
    body: {
      category_id: catId,
      item_name: itemName,
      item_condition: "good",
      availability_status: "available",
      image_url: uploadedImageUrl,
    },
  });
  assert.equal(createItemWithImgRes.status, 201, "Barang dengan foto harus berhasil dibuat");
  assert.equal(createItemWithImgRes.data.data.image_url, uploadedImageUrl);
  const createdItemId = createItemWithImgRes.data.data.item_id;

  // 7. Verifikasi file foto dapat diakses secara statis melalui endpoint
  const staticRes = await fetch(`${baseUrl}${uploadedImageUrl}`);
  assert.equal(staticRes.status, 200, "File foto harus dapat diakses statis via URL");

  // Juga dapat diakses via /uploads/items/...
  const cleanPath = uploadedImageUrl.replace("/api", "");
  const directStaticRes = await fetch(`${baseUrl}${cleanPath}`);
  assert.equal(directStaticRes.status, 200, "File foto juga dapat diakses via /uploads/items/...");

  // 8. Edit barang tanpa mengubah foto -> image_url lama tetap dipertahankan
  const updateWithoutImgRes = await req(`/api/inventory/items/${createdItemId}`, {
    method: "PUT",
    headers: { Authorization: `Bearer ${tendikToken}` },
    body: {
      category_id: catId,
      item_name: `${itemName} Updated`,
      item_condition: "good",
      availability_status: "available",
    },
  });
  assert.equal(updateWithoutImgRes.status, 200, "Update barang tanpa ubah foto harus berhasil");
  assert.equal(
    updateWithoutImgRes.data.data.image_url,
    uploadedImageUrl,
    "image_url lama harus tetap dipertahankan"
  );

  // 9. Ambil detail barang -> image_url tampil lengkap
  const getItemRes = await req(`/api/inventory/items/${createdItemId}`, {
    headers: { Authorization: `Bearer ${tendikToken}` },
  });
  assert.equal(getItemRes.status, 200);
  assert.equal(getItemRes.data.data.image_url, uploadedImageUrl);
});



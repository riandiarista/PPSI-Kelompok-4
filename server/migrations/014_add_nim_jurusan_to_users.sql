-- Migration 014: Tambah kolom nim dan jurusan pada tabel users
-- Digunakan untuk identitas akademik peminjam (termasuk pada notifikasi email persetujuan Kadep).

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS nim VARCHAR(50),
  ADD COLUMN IF NOT EXISTS jurusan VARCHAR(150);

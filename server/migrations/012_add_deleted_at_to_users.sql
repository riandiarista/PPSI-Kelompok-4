-- Migration 012: Tambah kolom deleted_at pada tabel users untuk mendukung soft-delete
-- dan menjamin integritas histori transaksi peminjaman terdahulu yang sudah selesai.

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_users_deleted_at ON users(deleted_at);

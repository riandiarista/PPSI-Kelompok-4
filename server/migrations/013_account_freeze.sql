-- Migration 013: Freeze / penonaktifan sementara akun (#48)
-- Berbeda dengan is_active (nonaktif permanen sampai diaktifkan manual),
-- akun yang dibekukan otomatis bisa login kembali setelah frozen_until terlewati.

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS frozen_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS frozen_until TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS frozen_reason TEXT,
  ADD COLUMN IF NOT EXISTS frozen_by INTEGER REFERENCES users(user_id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_users_frozen_until ON users(frozen_until) WHERE frozen_until IS NOT NULL;

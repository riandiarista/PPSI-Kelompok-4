-- Samakan zona waktu sesi database dengan WIB di semua lingkungan.
-- Neon default-nya UTC, sementara logika tanggal (CURRENT_DATE, ::date) diasumsikan WIB.
-- Berlaku untuk koneksi baru setelah migration ini dijalankan.
DO $$
BEGIN
  EXECUTE format('ALTER DATABASE %I SET timezone TO %L', current_database(), 'Asia/Jakarta');
END $$;

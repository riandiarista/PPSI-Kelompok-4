-- Migration 015: Batas pengembalian = Hari H pukul 16:00 WIB
-- Sebelumnya due_at disalin mentah dari planned_end_at, yang bersifat eksklusif
-- (00:00 WIB hari SETELAH hari terakhir peminjaman). Sekarang due_at = tanggal WIB
-- hari terakhir (planned_end_at - 1 ms) pukul 16:00 WIB.
--
-- Hanya transaksi yang masih berjalan ('borrowed' / 'overdue') dan masih memakai
-- batas lama (due_at = planned_end_at) yang dikoreksi. Riwayat pengembalian yang
-- sudah selesai tidak diubah karena late_days & poinnya sudah final.

UPDATE loan_transactions lt
   SET due_at = (
         (((lr.planned_end_at - INTERVAL '1 millisecond') AT TIME ZONE 'Asia/Jakarta')::date
           + TIME '16:00') AT TIME ZONE 'Asia/Jakarta'
       )
  FROM loan_requests lr
 WHERE lr.request_id = lt.request_id
   AND lt.transaction_status IN ('borrowed', 'overdue')
   AND lt.due_at = lr.planned_end_at;

-- Menghapus dua tabel yang tidak lagi dipakai kode:
--   transaksi_layanan: digantikan kolom transaksi.rincian_layanan (007).
--   profil_usaha:      tidak pernah diisi dan hanya dibaca untuk kop laporan; kop kini memakai nama tetap.
-- Jalankan SETELAH server memakai kode terbaru, karena kode lama masih membaca kedua tabel ini.
DROP TABLE IF EXISTS transaksi_layanan;
DROP TABLE IF EXISTS profil_usaha;

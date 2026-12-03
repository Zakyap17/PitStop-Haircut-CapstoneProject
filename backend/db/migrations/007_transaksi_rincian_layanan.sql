-- Rincian layanan walk-in dipindahkan dari tabel transaksi_layanan ke kolom transaksi.rincian_layanan.
-- Bentuk: [{"id": 3, "nama": "Fade Cut", "harga": 50000}, ...]. Langkah ini hanya menambah; tabel lama dihapus oleh 008.
ALTER TABLE transaksi ADD COLUMN IF NOT EXISTS rincian_layanan jsonb NOT NULL DEFAULT '[]'::jsonb;

DO $$
BEGIN
  IF to_regclass('public.transaksi_layanan') IS NOT NULL THEN
    UPDATE transaksi t
       SET rincian_layanan = (SELECT jsonb_agg(jsonb_build_object('id', tl.id_layanan, 'nama', tl.nama_layanan_snapshot, 'harga', tl.subtotal) ORDER BY tl.id_detail)
                                FROM transaksi_layanan tl WHERE tl.id_transaksi = t.id_transaksi)
     WHERE EXISTS (SELECT 1 FROM transaksi_layanan tl WHERE tl.id_transaksi = t.id_transaksi);
  END IF;
END $$;

// Gaya tombol yang dipakai bersama di halaman internal, supaya aksi kecil di tabel (Mulai, Selesai, Ubah status, ...)
// selalu tampil sebagai tombol, bukan teks biasa yang tidak kelihatan bisa diklik.
export const btn = {
  /** Aksi utama sebuah halaman atau dialog. */
  primary: 'rounded-lg bg-primary px-3.5 py-2 text-sm font-semibold text-white transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50',
  /** Aksi kecil yang mengubah keadaan di dalam tabel (Mulai, Selesai, Konfirmasi lunas). */
  action: 'rounded-md bg-primary px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50',
  /** Aksi kecil pendukung (Ubah status, Lihat riwayat, Kirim invoice). */
  outline: 'rounded-md border border-border bg-background px-3 py-1.5 text-xs font-semibold text-foreground transition-colors hover:bg-soft/70 disabled:cursor-not-allowed disabled:opacity-50',
  /** Aksi kecil yang merugikan atau tidak bisa dibatalkan (Customer terlambat). */
  danger: 'rounded-md border border-red-300 bg-red-50 px-3 py-1.5 text-xs font-semibold text-red-700 transition-colors hover:bg-red-100 disabled:cursor-not-allowed disabled:opacity-50',
} as const

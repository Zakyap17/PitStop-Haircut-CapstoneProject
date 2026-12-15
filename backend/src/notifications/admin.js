/**
 * Notifikasi untuk admin/kasir. Tiap kejadian penting pada booking menulis satu baris ke notifikasi_admin (lonceng di web
 * internal) dan, kalau cabangnya punya nomor WhatsApp notifikasi, satu pesan ke antrean WhatsApp yang sudah ada
 * (notifikasi_whatsapp, jadi ikut dicoba ulang kalau gagal).
 *
 * Aturan pentingnya: notifikasi TIDAK BOLEH menggagalkan booking. Penulisan dibungkus savepoint, jadi kalau tabelnya belum
 * dimigrasi atau ada galat apa pun, perubahan booking di transaksi yang sama tetap tersimpan.
 */
const { loadSettings } = require('../services/settings')
const { SELECT_BOOKING, toDto } = require('../services/booking-queries')

const KINDS = ['booking_baru', 'dp_dibayar', 'booking_dibatalkan', 'jadwal_diubah', 'customer_terlambat']
const RETENTION_DAYS = 30
const PRUNE_EVERY_MS = 60 * 60 * 1000

const rupiah = (value) => `Rp${Number(value).toLocaleString('id-ID')}`

/** "Selasa, 15 Des 2026 · 14.00" dari tanggal ISO dan jam "14:00". */
function whenText(date, time) {
  const label = new Date(`${date}T00:00:00Z`).toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
  return `${label} · ${String(time).replace(':', '.')}`
}

/** Judul dan isi notifikasi. `branchLabel` hanya terisi kalau toko punya lebih dari satu cabang. */
function buildNotice(kind, dto, { branchLabel = '', extra = {} } = {}) {
  const who = `${dto.customerName} (${dto.customerPhone ? `0${String(dto.customerPhone).slice(2)}` : 'tanpa nomor'})`
  const where = `${whenText(dto.date, dto.time)} · Kapster ${dto.barberName}${branchLabel}`
  switch (kind) {
    case 'booking_baru': {
      const waitingDp = dto.dp?.status === 'menunggu'
      return {
        title: `Booking baru ${dto.code}`,
        body: `${who} memesan ${dto.serviceName}.\n${where}\n${waitingDp ? `Menunggu DP ${rupiah(dto.dp.nominal)}. Konfirmasi setelah transfer diterima.` : 'Tanpa DP, booking langsung terkonfirmasi.'}`,
      }
    }
    case 'dp_dibayar':
      return { title: `DP dibayar ${dto.code}`, body: `${who} membayar DP ${rupiah(dto.dp?.nominal ?? 0)} lewat pembayaran online.\n${where}\nBooking sudah terkonfirmasi otomatis.` }
    case 'booking_dibatalkan':
      return { title: `Booking dibatalkan ${dto.code}`, body: `${who} · ${dto.serviceName}.\n${where}\nAlasan: ${extra.reason || 'tidak disebutkan'}. Slot kembali kosong.` }
    case 'jadwal_diubah':
      return { title: `Jadwal diubah ${dto.code}`, body: `${who} · ${dto.serviceName}.\nSebelumnya: ${extra.from || '-'}\nSekarang: ${where}` }
    case 'customer_terlambat':
      return { title: `Customer terlambat ${dto.code}`, body: `${who} ditandai terlambat untuk jadwal ${whenText(dto.date, dto.time)} · Kapster ${dto.barberName}${branchLabel}.\nHubungi customer atau atur ulang jadwalnya.` }
    default:
      throw new Error(`Jenis notifikasi admin tidak dikenal: ${kind}`)
  }
}

/**
 * Menulis notifikasi untuk satu booking. `db` boleh koneksi transaksi. Tanpa `reservation`, data booking dibaca sendiri
 * (keadaan terbaru di transaksi yang sama). Mengembalikan true kalau tertulis; tidak pernah melempar galat.
 */
async function notifyAdmins(db, { kind, bookingId, reservation = null, extra = {}, settings = null, now = null, log = console.error }) {
  let savepointOpen = false
  try {
    if (!KINDS.includes(kind)) throw new Error(`Jenis notifikasi admin tidak dikenal: ${kind}`)
    await db.query('SAVEPOINT notifikasi_admin')
    savepointOpen = true

    let dto = reservation
    if (!dto) {
      const row = (await db.query(`${SELECT_BOOKING} WHERE b.id_booking = $1`, [bookingId])).rows[0]
      if (!row) throw new Error(`Booking ${bookingId} tidak ditemukan`)
      dto = toDto(row, settings || (await loadSettings(db)))
    }
    const multi = (await db.query('SELECT count(*)::int AS n FROM cabang WHERE status_aktif')).rows[0].n > 1
    const notice = buildNotice(kind, dto, { branchLabel: multi && dto.branchName ? ` · Cabang ${dto.branchName}` : '', extra })

    const inserted = await db.query(
      `INSERT INTO notifikasi_admin (jenis, judul, isi, id_booking, id_cabang)
       SELECT $1, $2, $3, b.id_booking, b.id_cabang FROM booking b WHERE b.id_booking = $4
       RETURNING id_cabang`,
      [kind, notice.title, notice.body, bookingId],
    )
    const branchId = inserted.rows[0]?.id_cabang
    if (branchId) {
      const target = (await db.query('SELECT no_wa_notifikasi FROM cabang WHERE id_cabang = $1', [branchId])).rows[0]?.no_wa_notifikasi
      if (target) {
        await db.query(
          `INSERT INTO notifikasi_whatsapp (id_booking, no_tujuan, jenis_pesan, status_kirim, pesan, jadwal_kirim)
           VALUES ($1, $2, 'notifikasi_admin', 'menunggu', $3, COALESCE($4::timestamptz, now()))`,
          [bookingId, target, `*${notice.title}*\n${notice.body}\n\nBuka web admin untuk detailnya.`, now],
        )
      }
    }
    await db.query('RELEASE SAVEPOINT notifikasi_admin')
    return true
  } catch (error) {
    if (savepointOpen) await db.query('ROLLBACK TO SAVEPOINT notifikasi_admin').then(() => db.query('RELEASE SAVEPOINT notifikasi_admin')).catch(() => {})
    log(`[notifikasi-admin] ${kind} untuk booking ${bookingId} dilewati: ${error.message}`)
    return false
  }
}

let lastPrune = 0
/** Membuang notifikasi lama (lebih dari 30 hari) paling sering sekali per jam. Dipanggil dari putaran worker. */
async function pruneAdminNotices({ db, clock }) {
  const now = clock().getTime()
  if (now - lastPrune < PRUNE_EVERY_MS) return 0
  lastPrune = now
  try {
    const result = await db.query(`DELETE FROM notifikasi_admin WHERE dibuat_at < $1::timestamptz - make_interval(days => $2)`, [clock().toISOString(), RETENTION_DAYS])
    return result.rowCount ?? 0
  } catch {
    return 0 // tabel belum dimigrasi: tidak ada yang dibuang
  }
}

module.exports = { notifyAdmins, pruneAdminNotices, buildNotice, whenText, KINDS }

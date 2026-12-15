const { test, describe, before, after } = require('node:test')
const assert = require('node:assert/strict')
const { createMemoryProvider } = require('../src/notifications/providers')
const { buildNotice, notifyAdmins } = require('../src/notifications/admin')
const { startTestServer, booking, nextPhone } = require('./helpers')

let api
let provider
before(async () => {
  api = await startTestServer({ limits: { write: 1000, access: 1000 } })
  provider = createMemoryProvider()
})
after(async () => {
  await api.close()
})

const notices = async (code) =>
  (await api.db.query(
    `SELECT n.jenis, n.judul, n.isi, n.id_cabang::int AS cabang FROM notifikasi_admin n JOIN booking b ON b.id_booking = n.id_booking WHERE b.kode_booking = $1 ORDER BY n.id_notifikasi_admin`,
    [code],
  )).rows
const adminWhatsapp = async (code) =>
  (await api.db.query(
    `SELECT n.no_tujuan, n.pesan, n.jenis_pesan FROM notifikasi_whatsapp n JOIN booking b ON b.id_booking = n.id_booking WHERE b.kode_booking = $1 AND n.jenis_pesan = 'notifikasi_admin'`,
    [code],
  )).rows

describe('notifikasi admin', () => {
  test('isi pesan: judul dan isi memuat kode, pemesan, jadwal, kapster, dan DP', () => {
    const dto = {
      code: 'BO-1234', customerName: 'Budi', customerPhone: '6281234567890', serviceName: 'Haircut Dewasa', date: '2026-12-15', time: '14:00',
      barberName: 'Bima', branchName: 'Cabang Dua', dp: { nominal: 25000, status: 'menunggu' },
    }
    const created = buildNotice('booking_baru', dto, { branchLabel: ' · Cabang Dua' })
    assert.equal(created.title, 'Booking baru BO-1234')
    assert.match(created.body, /Budi \(081234567890\)/)
    assert.match(created.body, /Selasa, 15 Des 2026 · 14\.00/)
    assert.match(created.body, /Kapster Bima · Cabang Dua/)
    assert.match(created.body, /Menunggu DP Rp25\.000/)
    assert.match(buildNotice('jadwal_diubah', dto, { extra: { from: 'Senin · 10.00' } }).body, /Sebelumnya: Senin · 10\.00/)
    assert.match(buildNotice('booking_dibatalkan', dto, { extra: { reason: 'DP tidak dibayar tepat waktu' } }).body, /Alasan: DP tidak dibayar tepat waktu/)
    assert.match(buildNotice('customer_terlambat', dto).title, /terlambat BO-1234/)
    assert.throws(() => buildNotice('aneh', dto))
  })

  test('booking baru menulis notifikasi untuk cabangnya, tanpa WhatsApp kalau nomor belum diisi', async () => {
    const created = await api.post('/api/reservations', booking({ time: '10:00', customerPhone: nextPhone() }))
    assert.equal(created.status, 201)
    const rows = await notices(created.body.reservation.code)
    assert.deepEqual(rows.map((row) => row.jenis), ['booking_baru'])
    assert.ok(rows[0].cabang > 0)
    assert.deepEqual(await adminWhatsapp(created.body.reservation.code), [])
  })

  test('cabang dengan nomor WhatsApp notifikasi: pesan masuk antrean dan terkirim ke nomor itu, bukan ke customer', async () => {
    await api.db.query(`UPDATE cabang SET no_wa_notifikasi = '6281299990000'`)
    const phone = nextPhone()
    const created = await api.post('/api/reservations', booking({ time: '11:00', customerPhone: phone }))
    const code = created.body.reservation.code
    const queued = await adminWhatsapp(code)
    assert.equal(queued.length, 1)
    assert.equal(queued[0].no_tujuan, '6281299990000')
    assert.match(queued[0].pesan, new RegExp(`Booking baru ${code}`))

    await api.tick(provider)
    assert.ok(provider.sent.some((message) => message.to === '6281299990000' && message.message.includes(code)), 'admin menerima WhatsApp')
    assert.ok(provider.sent.some((message) => message.to !== '6281299990000' && message.message.includes(code)), 'customer tetap menerima pesannya sendiri')

    // Status WhatsApp yang dilihat customer tidak boleh ikut berubah karena pesan admin.
    const seen = (await api.post('/api/reservations/lookup', { code, phone })).body.reservation
    assert.notEqual(seen.whatsapp?.to, '0812••••000')
    assert.match(seen.whatsapp.to, /^0812••••\d{3}$/)
    assert.notEqual(seen.whatsapp.to.slice(-3), '000', 'nomor admin 6281299990000 tidak bocor ke customer')
    await api.db.query(`UPDATE cabang SET no_wa_notifikasi = NULL`)
  })

  test('batal dan ubah jadwal oleh customer menulis notifikasi dengan jadwal sebelum dan sesudah', async () => {
    const phone = nextPhone()
    const created = await api.post('/api/reservations', booking({ time: '12:00', customerPhone: phone }))
    const code = created.body.reservation.code
    const moved = await api.post(`/api/reservations/${code}/reschedule`, { phone, barberId: created.body.reservation.barberId, date: '2026-11-26', time: '13:00' })
    assert.equal(moved.status, 200, JSON.stringify(moved.body))
    const cancelled = await api.post(`/api/reservations/${code}/cancel`, { phone })
    assert.equal(cancelled.status, 200)
    const rows = await notices(code)
    assert.deepEqual(rows.map((row) => row.jenis), ['booking_baru', 'jadwal_diubah', 'booking_dibatalkan'])
    assert.match(rows[1].isi, /Sebelumnya: Rabu, 25 Nov 2026 · 12\.00/)
    assert.match(rows[1].isi, /Sekarang: Kamis, 26 Nov 2026 · 13\.00/)
    assert.match(rows[2].isi, /Dibatalkan oleh pelanggan/)
  })

  test('DP yang kedaluwarsa dibatalkan otomatis dan admin diberi tahu', async () => {
    const created = await api.post('/api/reservations', booking({ time: '14:00', customerPhone: nextPhone() }))
    const code = created.body.reservation.code
    api.advance(130) // melewati batas bayar DP 120 menit
    await api.tick(provider)
    const rows = await notices(code)
    assert.deepEqual(rows.map((row) => row.jenis), ['booking_baru', 'booking_dibatalkan'])
    assert.match(rows[1].isi, /DP tidak dibayar tepat waktu/)
    api.at('2026-11-25T02:00:00Z')
  })

  test('kegagalan notifikasi tidak menggagalkan booking (tabel hilang atau jenis salah)', async () => {
    const logs = []
    assert.equal(await notifyAdmins(api.db, { kind: 'jenis_aneh', bookingId: 1, log: (line) => logs.push(line) }), false)
    assert.equal(await notifyAdmins(api.db, { kind: 'booking_baru', bookingId: 999999, log: (line) => logs.push(line) }), false)
    assert.equal(logs.length, 2)

    await api.db.exec('ALTER TABLE notifikasi_admin RENAME TO notifikasi_admin_lama')
    try {
      const created = await api.post('/api/reservations', booking({ time: '15:00', customerPhone: nextPhone() }))
      assert.equal(created.status, 201, 'booking tetap dibuat walau tabel notifikasi tidak ada')
      const found = await api.post('/api/reservations/lookup', { code: created.body.reservation.code, phone: created.body.reservation.customerPhone })
      assert.equal(found.status, 200)
    } finally {
      await api.db.exec('ALTER TABLE notifikasi_admin_lama RENAME TO notifikasi_admin')
    }
  })

  test('nomor admin tidak muncul di katalog publik', async () => {
    await api.db.query(`UPDATE cabang SET no_wa_notifikasi = '6281299990000'`)
    const text = JSON.stringify((await api.get('/api/catalog')).body)
    assert.ok(!text.includes('6281299990000') && !text.includes('no_wa_notifikasi'))
    await api.db.query(`UPDATE cabang SET no_wa_notifikasi = NULL`)
  })
})

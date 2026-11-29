const { test, describe, before, after } = require('node:test')
const assert = require('node:assert/strict')
const { createDb } = require('../src/db')
const { runMigrations } = require('../src/db/migrate')
const { createMidtrans, signatureFor } = require('../src/payments/midtrans')
const { createMemoryProvider } = require('../src/notifications/providers')
const { loadSchedules, loadBusyIntervals, loadDayState } = require('../src/services/availability')
const { createBooking, rescheduleBooking, cancelBooking } = require('../src/services/bookings')
const { requestOtp, verifyOtp, TTL_SECONDS, RESEND_COOLDOWN_SECONDS, MAX_ATTEMPTS } = require('../src/services/otp')
const { loadHistory } = require('../src/services/history')
const { startOnlinePayment, handleNotification, syncPayment, applyTransactionStatus } = require('../src/services/payments')
const { expireInTx } = require('../src/notifications/outbox')
const { loadSettings } = require('../src/services/settings')
const { startTestServer, booking, nextPhone, WEDNESDAY_9AM } = require('./helpers')

const SERVER_KEY = 'SB-Mid-server-WBTEST'

describe('WB-BKG: customer booking, pricing, scheduling, concurrency, and lifecycle gaps', () => {
  test('WB-BKG-01: Zod create schema rejects every malformed/missing field without writing any rows', async () => {
    const api = await startTestServer({ otpRequired: false })
    try {
      const invalidPayloads = [
        { ...booking(), serviceId: '' },
        { ...booking(), serviceId: '   ' },
        { ...booking(), date: '2026/11/25' },
        { ...booking(), time: '9:00' },
        { ...booking(), time: '24:00' },
        { ...booking(), customerName: 'A' },
        { ...booking(), customerName: '   ' },
        { ...booking(), customerName: 'X'.repeat(101) },
        { ...booking(), customerPhone: '081234' },
        { ...booking(), customerPhone: '0'.repeat(31) },
        { ...booking(), otpCode: '12345' },
        { ...booking(), otpCode: 'abcdef' },
        { ...booking(), hairstyle: 'H'.repeat(81) },
      ]

      for (const payload of invalidPayloads) {
        const res = await api.post('/api/reservations', payload)
        assert.equal(res.status, 400, JSON.stringify(payload))
        assert.equal(res.body.error.code, 'invalid_input', JSON.stringify(payload))
      }

      const counts = await api.db.query(`
        SELECT (SELECT count(*)::int FROM booking) AS bookings,
               (SELECT count(*)::int FROM booking_layanan) AS lines,
               (SELECT count(*)::int FROM pembayaran) AS payments,
               (SELECT count(*)::int FROM customer) AS customers,
               (SELECT count(*)::int FROM notifikasi_whatsapp) AS notices
      `)
      assert.deepEqual(counts.rows[0], { bookings: 0, lines: 0, payments: 0, customers: 0, notices: 0 })
    } finally {
      await api.close()
    }
  })

  test('WB-BKG-03 & WB-BKG-04: computeDp branches (default fallback, 0%, 50%, 100%, future date, and cap at total)', async () => {
    const api = await startTestServer({ otpRequired: false })
    try {
      const ownerId = (await api.db.query('SELECT id_pengguna::int AS id FROM pengguna LIMIT 1')).rows[0].id

      // 1. No pengaturan_dp row -> uses dpDefaultNominal (25000), and caps at total if service price < 25000
      await api.db.query(`INSERT INTO layanan (nama_layanan, deskripsi, harga, durasi_menit, status_aktif, slug) VALUES ('Cukur Cepat', 'Cepat', 15000, 20, true, 'cukur-cepat')`)
      const capped = await api.post('/api/reservations', booking({ serviceId: 'cukur-cepat', date: '2026-11-26', time: '10:00' }))
      assert.equal(capped.status, 201)
      assert.equal(capped.body.reservation.dp.nominal, 15000, 'DP default 25000 capped at service price 15000')
      assert.equal(capped.body.reservation.status, 'menunggu_pembayaran')

      // Verify booking, booking_layanan, pembayaran, and notifikasi_whatsapp persisted atomically
      const persisted = await api.db.query(
        `SELECT b.total_harga::int AS total, b.nominal_dp::int AS dp, bl.harga_satuan::int AS unit, bl.subtotal::int AS sub,
                p.jenis_pembayaran, p.status_pembayaran, p.nominal::int AS pay_nom, n.jenis_pesan, n.status_kirim
           FROM booking b
           JOIN booking_layanan bl ON bl.id_booking = b.id_booking
           JOIN pembayaran p ON p.id_booking = b.id_booking
           JOIN notifikasi_whatsapp n ON n.id_booking = b.id_booking
          WHERE b.kode_booking = $1`,
        [capped.body.reservation.code],
      )
      assert.deepEqual(persisted.rows[0], {
        total: 15000,
        dp: 15000,
        unit: 15000,
        sub: 15000,
        jenis_pembayaran: 'dp',
        status_pembayaran: 'menunggu',
        pay_nom: 15000,
        jenis_pesan: 'instruksi_dp',
        status_kirim: 'menunggu',
      })

      // 2. Future effective date is ignored until effective; 50% active rule applies with rounding
      await api.db.query(`INSERT INTO pengaturan_dp (id_pengguna, persentase_dp, berlaku_sejak) VALUES ($1, 50, '2020-01-01')`, [ownerId])
      await api.db.query(`INSERT INTO pengaturan_dp (id_pengguna, persentase_dp, berlaku_sejak) VALUES ($1, 80, '2099-01-01')`, [ownerId])
      const fifty = await api.post('/api/reservations', booking({ serviceId: 'shaving-beard', date: '2026-11-26', time: '11:00' }))
      assert.equal(fifty.status, 201)
      assert.equal(fifty.body.reservation.dp.nominal, 17500, '50% of 35000 = 17500 (future 80% ignored)')

      // 3. 100% DP
      await api.db.query(`INSERT INTO pengaturan_dp (id_pengguna, persentase_dp, berlaku_sejak) VALUES ($1, 100, '2020-02-01')`, [ownerId])
      const hundred = await api.post('/api/reservations', booking({ serviceId: 'haircut-dewasa', date: '2026-11-26', time: '12:00' }))
      assert.equal(hundred.status, 201)
      assert.equal(hundred.body.reservation.dp.nominal, 50000)

      // 4. 0% DP -> immediate confirmation, no pembayaran row, bukti_booking enqueued
      await api.db.query(`INSERT INTO pengaturan_dp (id_pengguna, persentase_dp, berlaku_sejak) VALUES ($1, 0, '2020-03-01')`, [ownerId])
      const zero = await api.post('/api/reservations', booking({ serviceId: 'haircut-dewasa', date: '2026-11-26', time: '13:00' }))
      assert.equal(zero.status, 201)
      assert.equal(zero.body.reservation.status, 'dikonfirmasi')
      assert.equal(zero.body.reservation.dp.nominal, 0)
      assert.equal(zero.body.reservation.dp.status, null)
      const zeroNotices = await api.db.query(
        `SELECT jenis_pesan FROM notifikasi_whatsapp n JOIN booking b ON b.id_booking=n.id_booking WHERE b.kode_booking=$1`,
        [zero.body.reservation.code],
      )
      assert.deepEqual(zeroNotices.rows.map((r) => r.jenis_pesan), ['bukti_booking'])
    } finally {
      await api.close()
    }
  })

  test('WB-BKG-07 & WB-BKG-08: DB schedule gaps, expired holds, active holds, and excludeCode in loadDayState', async () => {
    const api = await startTestServer({ otpRequired: false })
    try {
      const settings = await loadSettings(api.db)
      const clock = () => api.clock.current
      const rizkyId = (await api.db.query(`SELECT id_capster::int AS id FROM capster WHERE slug='rizky'`)).rows[0].id

      // Seed split schedule windows for Rizky on 2026-11-26: 10:00-12:00 tersedia, 12:00-14:00 libur, 14:00-17:00 tersedia
      await api.db.query(
        `INSERT INTO jadwal_capster (id_capster, tanggal, jam_mulai, jam_selesai, status_slot) VALUES
         ($1, '2026-11-26', '10:00', '12:00', 'tersedia'),
         ($1, '2026-11-26', '12:00', '14:00', 'libur'),
         ($1, '2026-11-26', '14:00', '17:00', 'tersedia')`,
        [rizkyId],
      )
      const schedules = await loadSchedules(api.db, '2026-11-26')
      assert.equal(schedules[rizkyId].length, 3)

      const avail = await api.get('/api/availability?date=2026-11-26&serviceId=haircut-dewasa')
      const barbersAt = (t) => avail.body.slots.find((s) => s.time === t).barbers
      assert.ok(barbersAt('10:00').includes('rizky'))
      assert.ok(!barbersAt('12:00').includes('rizky'), 'gap/libur window is excluded')
      assert.ok(barbersAt('14:00').includes('rizky'))
      assert.ok(!barbersAt('17:00').includes('rizky'), '17:00 is outside 14:00-17:00 window')

      // Create booking at 14:00 -> active hold blocks 14:00
      const created = await api.post('/api/reservations', booking({ barberId: 'rizky', date: '2026-11-26', time: '14:00' }))
      assert.equal(created.status, 201)
      const code = created.body.reservation.code

      const busyActive = await loadBusyIntervals(api.db, '2026-11-26', { settings, clock })
      assert.equal(busyActive.length, 1)

      // excludeCode excludes own booking during reschedule check
      const dayExcluded = await loadDayState(api.db, '2026-11-26', { settings, clock, excludeCode: code })
      assert.equal(dayExcluded.busy.length, 0)

      // Advance past dpHoldMinutes (120m) -> expired hold no longer returned by loadBusyIntervals
      api.advance(120)
      const busyExpired = await loadBusyIntervals(api.db, '2026-11-26', { settings, clock })
      assert.equal(busyExpired.length, 0)
    } finally {
      await api.close()
    }
  })

  test('WB-BKG-09: auto-assign fallback when least-loaded capster is busy at requested slot', async () => {
    const api = await startTestServer({ otpRequired: false })
    try {
      // On 2026-11-27 (Friday), all 4 capsters work: rizky(1), andi(2), bima(3), fajar(4).
      // Give rizky 0 bookings on 14:00? No, block rizky ONLY at 14:00 via jadwal_capster 10:00-12:00,
      // and give andi 1 booking at 10:00, bima 0 bookings (free), fajar 0 bookings (free).
      const rizkyId = (await api.db.query(`SELECT id_capster::int AS id FROM capster WHERE slug='rizky'`)).rows[0].id
      await api.db.query(`INSERT INTO jadwal_capster (id_capster, tanggal, jam_mulai, jam_selesai, status_slot) VALUES ($1, '2026-11-27', '10:00', '12:00', 'tersedia')`, [rizkyId])
      await api.post('/api/reservations', booking({ date: '2026-11-27', time: '10:00', barberId: 'andi' }))

      // Request 'any' at 14:00: rizky has load 0 (first in sort) but unavailable at 14:00; andi has load 1; bima & fajar have load 0 -> bima (lower id) selected!
      const auto = await api.post('/api/reservations', booking({ date: '2026-11-27', time: '14:00', barberId: 'any' }))
      assert.equal(auto.status, 201)
      assert.equal(auto.body.reservation.barberId, 'bima')
    } finally {
      await api.close()
    }
  })

  test('WB-BKG-10: concurrent overlapping bookings with distinct phones allow at most one winner', async () => {
    const api = await startTestServer({ otpRequired: false })
    try {
      const p1 = nextPhone()
      const p2 = nextPhone()
      // 10:00 90-min (reserves 10:00-12:00) vs 11:00 45-min (reserves 11:00-12:00) for same capster & date
      const [r1, r2] = await Promise.all([
        api.post('/api/reservations', booking({ date: '2026-11-27', time: '10:00', barberId: 'rizky', serviceId: 'hair-coloring', customerPhone: p1 })),
        api.post('/api/reservations', booking({ date: '2026-11-27', time: '11:00', barberId: 'rizky', serviceId: 'haircut-dewasa', customerPhone: p2 })),
      ])
      const statuses = [r1.status, r2.status].sort()
      assert.deepEqual(statuses, [201, 409])
      const rows = await api.db.query(`SELECT count(*)::int AS n FROM booking`)
      assert.equal(rows.rows[0].n, 1)
    } finally {
      await api.close()
    }
  })

  test('WB-BKG-11: lookup error equivalence between wrong phone, unknown code, and malformed phone', async () => {
    const api = await startTestServer({ otpRequired: false })
    try {
      const phone = nextPhone()
      const created = await api.post('/api/reservations', booking({ customerPhone: phone, date: '2026-11-26', time: '10:00' }))
      const code = created.body.reservation.code

      const wrongPhone = await api.post('/api/reservations/lookup', { code, phone: nextPhone() })
      const unknownCode = await api.post('/api/reservations/lookup', { code: 'PS-9999', phone })
      const badPhone = await api.post('/api/reservations/lookup', { code, phone: 'not-a-phone' })

      assert.equal(wrongPhone.status, 404)
      assert.deepEqual(wrongPhone.body, unknownCode.body)
      assert.deepEqual(wrongPhone.body, badPhone.body)
    } finally {
      await api.close()
    }
  })

  test('WB-BKG-12 & WB-BKG-13: reschedule rollback on conflict/out-of-range and exact dpHoldMinutes expiry boundary', async () => {
    const api = await startTestServer({ otpRequired: false })
    try {
      const p1 = nextPhone()
      const p2 = nextPhone()
      const b1 = (await api.post('/api/reservations', booking({ customerPhone: p1, date: '2026-11-26', time: '10:00', barberId: 'rizky' }))).body.reservation
      const b2 = (await api.post('/api/reservations', booking({ customerPhone: p2, date: '2026-11-26', time: '11:00', barberId: 'rizky' }))).body.reservation
      await api.confirmDp(b2.code)

      // Occupied slot & out-of-range date preserve original booking and do not enqueue jadwal_diubah
      const conflictRes = await api.post(`/api/reservations/${b1.code}/reschedule`, { phone: p1, barberId: 'rizky', date: '2026-11-26', time: '11:00' })
      assert.equal(conflictRes.status, 409)
      const oorRes = await api.post(`/api/reservations/${b1.code}/reschedule`, { phone: p1, barberId: 'rizky', date: '2026-12-25', time: '10:00' })
      assert.equal(oorRes.status, 400)
      assert.equal(oorRes.body.error.code, 'date_out_of_range')

      const unchanged = await api.post('/api/reservations/lookup', { code: b1.code, phone: p1 })
      assert.equal(unchanged.body.reservation.time, '10:00')
      assert.equal(unchanged.body.reservation.rescheduleCount, 0)

      // Cancel on completed booking -> 409 not_active
      await api.confirmDp(b1.code)
      await api.settle(b1.code)
      const cancelDone = await api.post(`/api/reservations/${b1.code}/cancel`, { phone: p1 })
      assert.equal(cancelDone.status, 409)
      assert.equal(cancelDone.body.error.code, 'not_active')

      // Exact expiry boundary: booking created at 02:00:00Z, dpHoldMinutes=120 -> expires at <= 04:00:00Z
      const p3 = nextPhone()
      const b3 = (await api.post('/api/reservations', booking({ customerPhone: p3, date: '2026-11-27', time: '14:00', barberId: 'bima' }))).body.reservation
      const settings = await loadSettings(api.db)

      // 119 minutes 59 seconds later -> NOT expired
      api.at('2026-11-25T03:59:59.000Z')
      const beforeBoundary = await api.db.transaction((tx) => expireInTx(tx, { settings, clock: () => api.clock.current }))
      assert.equal(beforeBoundary, 0)

      // Exactly 120 minutes later -> expired!
      api.at('2026-11-25T04:00:00.000Z')
      const atBoundary = await api.db.transaction((tx) => expireInTx(tx, { settings, clock: () => api.clock.current }))
      assert.equal(atBoundary, 1)

      // Second tick is idempotent (0 new expirations, only 1 pembatalan message)
      const secondRun = await api.db.transaction((tx) => expireInTx(tx, { settings, clock: () => api.clock.current }))
      assert.equal(secondRun, 0)
      const msgs = await api.db.query(
        `SELECT jenis_pesan FROM notifikasi_whatsapp n JOIN booking b ON b.id_booking=n.id_booking WHERE b.kode_booking=$1`,
        [b3.code],
      )
      assert.equal(msgs.rows.filter((r) => r.jenis_pesan === 'pembatalan').length, 1)
    } finally {
      await api.close()
    }
  })
})

describe('WB-OTP & WB-HIST: OTP boundaries, transaction rollback/race, and history limits', () => {
  test('WB-OTP-01 & WB-OTP-02: cooldown boundary, exact expiry timestamp, lockout, and history purpose', async () => {
    const db = await createDb({ databaseUrl: '', dataDir: undefined })
    await runMigrations(db)
    const provider = createMemoryProvider()
    let now = new Date('2026-11-25T02:00:00.000Z')
    const clock = () => now

    try {
      const phone = '081277700001'
      // Existing customer name must NOT be overwritten by OTP request
      await requestOtp({ db, clock, whatsappProvider: provider }, { phone, customerName: 'Nama Awal' })
      // Advance 59s -> cooldown still active (1s left)
      now = new Date(now.getTime() + 59_000)
      await assert.rejects(
        requestOtp({ db, clock, whatsappProvider: provider }, { phone, customerName: 'Nama Baru' }),
        (err) => err.status === 429 && err.code === 'otp_cooldown',
      )
      // Advance 1s (exactly 60s elapsed) -> allowed!
      now = new Date(now.getTime() + 1_000)
      await requestOtp({ db, clock, whatsappProvider: provider }, { phone, customerName: 'Nama Baru' })
      const custName = (await db.query(`SELECT nama_customer FROM customer WHERE no_whatsapp='6281277700001'`)).rows[0].nama_customer
      assert.equal(custName, 'Nama Awal', 'requestOtp must not overwrite existing customer name')

      const code = /\*(\d{6})\*/.exec(provider.sent.at(-1).message)[1]
      const wrong = code === '000000' ? '111111' : '000000'

      // 4 wrong attempts -> otp_invalid, percobaan incremented
      for (let i = 1; i <= 4; i++) {
        await assert.rejects(verifyOtp({ db, clock }, { phone, code: wrong }), (err) => err.code === 'otp_invalid')
      }
      // 5th wrong attempt -> otp_attempts (429)
      await assert.rejects(verifyOtp({ db, clock }, { phone, code: wrong }), (err) => err.status === 429 && err.code === 'otp_attempts')
      // Even correct code is now blocked
      await assert.rejects(verifyOtp({ db, clock }, { phone, code }), (err) => err.status === 429 && err.code === 'otp_attempts')

      // Request 3rd OTP in window (after 60s), test exact expiry boundary (TTL_SECONDS = 300)
      now = new Date(now.getTime() + RESEND_COOLDOWN_SECONDS * 1000)
      await requestOtp({ db, clock, whatsappProvider: provider }, { phone, customerName: 'Nama Awal' })
      const code3 = /\*(\d{6})\*/.exec(provider.sent.at(-1).message)[1]

      // 1ms before expiry -> valid
      const issuedAt = now.getTime()
      now = new Date(issuedAt + TTL_SECONDS * 1000 - 1)
      const verified = await verifyOtp({ db, clock }, { phone, code: code3 })
      assert.ok(verified.otpId > 0)

      // Exactly at expiry timestamp -> otp_expired (<= boundary)
      now = new Date(issuedAt + TTL_SECONDS * 1000)
      await assert.rejects(verifyOtp({ db, clock }, { phone, code: code3 }), (err) => err.status === 400 && err.code === 'otp_expired')

      // 4th request within 10 min window -> otp_limit
      await assert.rejects(
        requestOtp({ db, clock, whatsappProvider: provider }, { phone, customerName: 'Nama Awal' }),
        (err) => err.status === 429 && err.code === 'otp_limit',
      )

      // History OTP for customer row WITH 0 bookings -> non-revealing return, 0 messages sent
      const sentBefore = provider.sent.length
      const histRes = await requestOtp({ db, clock, whatsappProvider: provider }, { phone, purpose: 'history' })
      assert.match(histRes.to, /^0812••••001$/)
      assert.equal(provider.sent.length, sentBefore)
    } finally {
      await db.close()
    }
  })

  test('WB-OTP-03: concurrent booking requests using the same OTP allow only one consumption', async () => {
    const api = await startTestServer({ otpRequired: true, whatsappProvider: createMemoryProvider() })
    try {
      const phone = nextPhone()
      // Create OTP via direct service or HTTP
      const provider = createMemoryProvider()
      await requestOtp({ db: api.db, clock: () => api.clock.current, whatsappProvider: provider }, { phone, customerName: 'Budi' })
      const code = /\*(\d{6})\*/.exec(provider.sent[0].message)[1]

      // Race two concurrent bookings on DIFFERENT barbers using the SAME OTP code
      const [a, b] = await Promise.all([
        api.post('/api/reservations', booking({ customerPhone: phone, otpCode: code, date: '2026-11-27', time: '10:00', barberId: 'rizky' })),
        api.post('/api/reservations', booking({ customerPhone: phone, otpCode: code, date: '2026-11-27', time: '11:00', barberId: 'bima' })),
      ])
      const statuses = [a.status, b.status].sort()
      assert.deepEqual(statuses, [201, 400])
      const loser = a.status === 400 ? a : b
      assert.equal(loser.body.error.code, 'otp_required')
    } finally {
      await api.close()
    }
  })

  test('WB-HIST-01 & WB-HIST-02: empty customer history and MAX_ITEMS=100 cap newest-first', async () => {
    const db = await createDb({ databaseUrl: '', dataDir: undefined })
    await runMigrations(db)
    const provider = createMemoryProvider()
    let now = new Date('2026-11-25T02:00:00.000Z')
    const clock = () => now

    try {
      const emptyPhone = '081288800001'
      await requestOtp({ db, clock, whatsappProvider: provider }, { phone: emptyPhone, customerName: 'Kosong' })
      const emptyOtp = /\*(\d{6})\*/.exec(provider.sent.at(-1).message)[1]
      const emptyHist = await loadHistory({ db, clock }, { phone: emptyPhone, otpCode: emptyOtp })
      assert.deepEqual(emptyHist, { customerName: null, bookings: [] })

      // Seed 105 bookings for another customer directly via SQL
      const fullPhone = '6281288800002'
      const custId = (await db.query(`INSERT INTO customer (nama_customer, no_whatsapp) VALUES ('Pelanggan Ramai', $1) RETURNING id_customer::int AS id`, [fullPhone])).rows[0].id
      const capsterId = (await db.query(`SELECT id_capster::int AS id FROM capster WHERE slug='rizky'`)).rows[0].id
      const serviceId = (await db.query(`SELECT id_layanan::int AS id FROM layanan WHERE slug='haircut-dewasa'`)).rows[0].id

      for (let i = 1; i <= 105; i++) {
        const dayOffset = Math.floor((i - 1) / 10)
        const slotHour = 10 + ((i - 1) % 10)
        const dateStr = `2026-10-${String(10 + dayOffset).padStart(2, '0')}`
        const startStr = `${String(slotHour).padStart(2, '0')}:00`
        const endStr = `${String(slotHour + 1).padStart(2, '0')}:00`
        const code = `PS-${String(1000 + i)}`
        const bId = (
          await db.query(
            `INSERT INTO booking (kode_booking, id_customer, id_capster, tipe_booking, tanggal_booking, jam_mulai, jam_selesai, status_booking, total_harga, nominal_dp)
             VALUES ($1, $2, $3, 'online', $4::date, $5::time, $6::time, 'selesai', 50000, 25000) RETURNING id_booking::int AS id`,
            [code, custId, capsterId, dateStr, startStr, endStr],
          )
        ).rows[0].id
        await db.query(`INSERT INTO booking_layanan (id_booking, id_layanan, harga_satuan, subtotal) VALUES ($1, $2, 50000, 50000)`, [bId, serviceId])
      }

      await requestOtp({ db, clock, whatsappProvider: provider }, { phone: fullPhone, purpose: 'history' })
      const fullOtp = /\*(\d{6})\*/.exec(provider.sent.at(-1).message)[1]
      const hist = await loadHistory({ db, clock }, { phone: fullPhone, otpCode: fullOtp })
      assert.equal(hist.customerName, 'Pelanggan Ramai')
      assert.equal(hist.bookings.length, 100)
      assert.equal(hist.bookings[0].code, 'PS-1105', 'newest booking first')
      assert.equal(hist.bookings[99].code, 'PS-1006', 'oldest 5 truncated beyond 100')
    } finally {
      await db.close()
    }
  })
})

describe('WB-PAY: payment guards, condition coverage, invalid signature isolation, and late/sync paths', () => {
  test('WB-PAY-01..05: exhaustive payment conditions and guards', async () => {
    let statusCalls = 0
    const fakeState = { status: null, throwStatus: false }
    const fakeMidtrans = {
      name: 'midtrans',
      sandbox: true,
      async createTransaction({ orderId }) {
        return { token: `t-${orderId}`, redirectUrl: `https://pay.test/${orderId}` }
      },
      async getStatus() {
        statusCalls += 1
        if (fakeState.throwStatus) throw new Error('gateway timeout')
        return fakeState.status
      },
      verifySignature(n) {
        return Boolean(n && n.signature_key === signatureFor(SERVER_KEY, n))
      },
    }

    const api = await startTestServer({ otpRequired: false, midtrans: fakeMidtrans })
    try {
      const ownerId = (await api.db.query('SELECT id_pengguna::int AS id FROM pengguna LIMIT 1')).rows[0].id
      const phone = nextPhone()
      const created = await api.post('/api/reservations', booking({ customerPhone: phone, date: '2026-11-26', time: '10:00' }))
      const code = created.body.reservation.code

      // WB-PAY-01: startOnlinePayment guards
      // 1) exactly 2 minutes left -> allowed
      api.at('2026-11-25T03:58:00.000Z')
      const atTwoMin = await api.post(`/api/reservations/${code}/pay`, { phone })
      assert.equal(atTwoMin.status, 201)
      assert.equal(atTwoMin.body.expiresInMinutes, 2)

      // 2) under 2 minutes left (1m59s) -> hold_expired
      api.at('2026-11-25T03:58:01.000Z')
      const underTwo = await api.post(`/api/reservations/${code}/pay`, { phone })
      assert.equal(underTwo.status, 409)
      assert.equal(underTwo.body.error.code, 'hold_expired')
      api.at(WEDNESDAY_9AM)

      // 3) zero DP booking -> no_dp (if status manually waiting) or not_awaiting_payment
      await api.db.query(`INSERT INTO pengaturan_dp (id_pengguna, persentase_dp, berlaku_sejak) VALUES ($1, 0, '2020-01-01')`, [ownerId])
      const zeroBooking = (await api.post('/api/reservations', booking({ customerPhone: nextPhone(), date: '2026-11-26', time: '11:00' }))).body.reservation
      await api.db.query(`UPDATE booking SET status_booking = 'menunggu_pembayaran' WHERE kode_booking = $1`, [zeroBooking.code])
      const noDp = await api.post(`/api/reservations/${zeroBooking.code}/pay`, { phone: zeroBooking.customerPhone })
      assert.equal(noDp.status, 409)
      assert.equal(noDp.body.error.code, 'no_dp')
      await api.db.query('DELETE FROM pengaturan_dp')

      // 4) dp_status === 'dibayar' while booking status is still 'menunggu_pembayaran' -> already_paid
      await api.db.query(`UPDATE pembayaran SET status_pembayaran = 'dibayar' WHERE id_booking = (SELECT id_booking FROM booking WHERE kode_booking = $1)`, [code])
      const alreadyPaid = await api.post(`/api/reservations/${code}/pay`, { phone })
      assert.equal(alreadyPaid.status, 409)
      assert.equal(alreadyPaid.body.error.code, 'already_paid')
      await api.db.query(`UPDATE pembayaran SET status_pembayaran = 'menunggu' WHERE id_booking = (SELECT id_booking FROM booking WHERE kode_booking = $1)`, [code])

      // WB-PAY-02: handleNotification invalid payload, invalid signature MUST NOT call getStatus, 502 on gateway error, null status -> ignored
      assert.equal((await api.post('/api/payments/midtrans/notification', {})).status, 400)
      assert.equal((await api.post('/api/payments/midtrans/notification', { order_id: 123 })).status, 400)

      const callsBeforeBadSig = statusCalls
      const badSig = await api.post('/api/payments/midtrans/notification', { order_id: atTwoMin.body.orderId, status_code: '200', gross_amount: '25000.00', signature_key: 'bad' })
      assert.equal(badSig.status, 403)
      assert.equal(statusCalls, callsBeforeBadSig, 'invalid signature must not call getStatus')

      const validHook = { order_id: atTwoMin.body.orderId, status_code: '200', gross_amount: '25000.00' }
      validHook.signature_key = signatureFor(SERVER_KEY, validHook)

      fakeState.throwStatus = true
      assert.equal((await api.post('/api/payments/midtrans/notification', validHook)).status, 502)
      fakeState.throwStatus = false

      fakeState.status = null
      assert.deepEqual((await api.post('/api/payments/midtrans/notification', validHook)).body, { ok: true, result: 'ignored' })

      // WB-PAY-03: Condition coverage on applyTransactionStatus
      const ctx = { db: api.db, clock: () => api.clock.current }
      // status_code !== '200' + settlement -> ignored
      assert.equal((await applyTransactionStatus(ctx, { order_id: atTwoMin.body.orderId, status_code: '201', transaction_status: 'settlement', gross_amount: '25000.00' })).result, 'ignored')
      // status_code === '200' + capture + fraud_status === 'challenge' -> ignored
      assert.equal((await applyTransactionStatus(ctx, { order_id: atTwoMin.body.orderId, status_code: '200', transaction_status: 'capture', fraud_status: 'challenge', gross_amount: '25000.00' })).result, 'ignored')
      // unknown booking -> unknown_booking
      assert.equal((await applyTransactionStatus(ctx, { order_id: 'PS-0000-zzz', status_code: '200', transaction_status: 'settlement', gross_amount: '25000.00' })).result, 'unknown_booking')
      // booking without DP row -> ignored
      assert.equal((await applyTransactionStatus(ctx, { order_id: `${zeroBooking.code}-abc`, status_code: '200', transaction_status: 'settlement', gross_amount: '0' })).result, 'ignored')
      // status_code === '200' + capture + fraud_status undefined -> paid! (default accept)
      const capturePaid = await applyTransactionStatus(ctx, { order_id: atTwoMin.body.orderId, status_code: '200', transaction_status: 'capture', payment_type: 'credit_card', gross_amount: '25000.00' })
      assert.equal(capturePaid.result, 'paid')

      // WB-PAY-05: syncPayment gateway error -> 502; already confirmed booking does NOT call getStatus
      const p2 = nextPhone()
      const b2 = (await api.post('/api/reservations', booking({ customerPhone: p2, date: '2026-11-26', time: '12:00' }))).body.reservation
      await api.post(`/api/reservations/${b2.code}/pay`, { phone: p2 })
      fakeState.throwStatus = true
      assert.equal((await api.post(`/api/reservations/${b2.code}/pay/sync`, { phone: p2 })).status, 502)
      fakeState.throwStatus = false

      const callsBeforeConfirmedSync = statusCalls
      const confirmedSync = await api.post(`/api/reservations/${code}/pay/sync`, { phone })
      assert.equal(confirmedSync.status, 200)
      assert.equal(confirmedSync.body.result, 'ignored')
      assert.equal(statusCalls, callsBeforeConfirmedSync, 'already confirmed booking must not query gateway')

      // WB-PAY-04: late payment on canceled booking followed by repeat callback
      await api.post(`/api/reservations/${b2.code}/cancel`, { phone: p2 })
      const b2Order = (await api.db.query(`SELECT ref_gateway FROM pembayaran p JOIN booking b ON b.id_booking=p.id_booking WHERE b.kode_booking=$1`, [b2.code])).rows[0].ref_gateway
      const late1 = await applyTransactionStatus(ctx, { order_id: b2Order, status_code: '200', transaction_status: 'settlement', payment_type: 'gopay', gross_amount: '25000.00' })
      assert.equal(late1.result, 'paid_after_cancel')
      const late2 = await applyTransactionStatus(ctx, { order_id: b2Order, status_code: '200', transaction_status: 'settlement', payment_type: 'gopay', gross_amount: '25000.00' })
      assert.equal(late2.result, 'already_paid')
      const statusAfterLate = (await api.db.query(`SELECT status_booking FROM booking WHERE kode_booking=$1`, [b2.code])).rows[0].status_booking
      assert.equal(statusAfterLate, 'dibatalkan', 'canceled booking must remain dibatalkan')
    } finally {
      await api.close()
    }
  })
})

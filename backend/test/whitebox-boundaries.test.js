const { test, describe } = require('node:test')
const assert = require('node:assert/strict')
const {
  assertBookableDate,
  fitsShopHours,
  isCapsterFree,
  reserveMinutes,
  slotLengthMinutes,
} = require('../src/services/availability')
const { startTestServer, booking } = require('./helpers')

describe('whitebox boundary checks for scheduling helpers', () => {
  test('slot length handles empty, single, duplicate, unsorted, and irregular collections', () => {
    assert.equal(slotLengthMinutes([]), 60)
    assert.equal(slotLengthMinutes(['10:00']), 60)
    assert.equal(slotLengthMinutes(['10:00', '10:00']), 60)
    assert.equal(slotLengthMinutes(['13:00', '10:00', '11:30']), 90)
    assert.equal(slotLengthMinutes(['10:00', '12:00', '13:00']), 60)
  })

  test('reserved duration rounds upward and never reserves zero slots', () => {
    assert.equal(reserveMinutes(0, 60), 60)
    assert.equal(reserveMinutes(1, 60), 60)
    assert.equal(reserveMinutes(60, 60), 60)
    assert.equal(reserveMinutes(61, 60), 120)
    assert.equal(reserveMinutes(121, 60), 180)
  })

  test('bookable-date guard rejects malformed, impossible, past, and beyond-range dates', () => {
    const settings = { timezone: 'Asia/Jakarta', bookingDaysAhead: 7 }
    const clock = () => new Date('2026-11-25T02:00:00.000Z') // 09:00 WIB
    assert.throws(() => assertBookableDate('25-11-2026', settings, clock), { code: 'invalid_date' })
    assert.throws(() => assertBookableDate('2026-02-30', settings, clock), { code: 'invalid_date' })
    assert.throws(() => assertBookableDate('2026-11-24', settings, clock), { code: 'date_out_of_range' })
    assert.doesNotThrow(() => assertBookableDate('2026-11-25', settings, clock))
    assert.doesNotThrow(() => assertBookableDate('2026-12-01', settings, clock))
    assert.throws(() => assertBookableDate('2026-12-02', settings, clock), { code: 'date_out_of_range' })
  })

  test('shop-hours predicate covers opening, closing, break overlap, and same-day lead boundary', () => {
    const base = {
      date: '2026-11-25',
      settings: { timezone: 'Asia/Jakarta', opensAt: '10:00', closesAt: '21:00', breakFrom: '18:00', breakTo: '19:00', minLeadMinutes: 0 },
      clock: () => new Date('2026-11-25T02:00:00.000Z'), // 09:00 WIB
    }
    assert.equal(fitsShopHours({ ...base, startMinutes: 599, duration: 30 }), false)
    assert.equal(fitsShopHours({ ...base, startMinutes: 600, duration: 60 }), true)
    assert.equal(fitsShopHours({ ...base, startMinutes: 1020, duration: 60 }), true) // 17:00-18:00 ends exactly at break
    assert.equal(fitsShopHours({ ...base, startMinutes: 1021, duration: 60 }), false) // overlaps break
    assert.equal(fitsShopHours({ ...base, startMinutes: 1140, duration: 120 }), true) // 19:00 to close
    assert.equal(fitsShopHours({ ...base, startMinutes: 1200, duration: 61 }), false) // beyond close

    const leadSettings = { ...base.settings, opensAt: '00:00', closesAt: '23:59', breakFrom: null, breakTo: null, minLeadMinutes: 30 }
    assert.equal(fitsShopHours({ ...base, settings: leadSettings, startMinutes: 570, duration: 30 }), false) // exactly now + lead
    assert.equal(fitsShopHours({ ...base, settings: leadSettings, startMinutes: 571, duration: 30 }), true)
    assert.equal(fitsShopHours({ ...base, date: '2026-11-26', settings: leadSettings, startMinutes: 570, duration: 30 }), true)
  })

  test('capster availability uses weekly off days only when no date schedule exists', () => {
    const input = { capster: { id: 1, off_days: [] }, date: '2026-11-26', startMinutes: 600, duration: 60, busy: [] }
    assert.equal(isCapsterFree({ ...input, schedules: {} }), true)
    assert.equal(isCapsterFree({ ...input, capster: { id: 1, off_days: [4] }, schedules: {} }), false)
    assert.equal(isCapsterFree({ ...input, schedules: { 1: [{ start: 600, end: 660, status: 'tersedia' }] } }), true)
    assert.equal(isCapsterFree({ ...input, schedules: { 1: [{ start: 600, end: 659, status: 'tersedia' }] } }), false)
    assert.equal(isCapsterFree({ ...input, schedules: { 1: [{ start: 600, end: 660, status: 'libur' }] } }), false)
  })

  test('busy interval uses strict overlap so adjacent appointments remain available', () => {
    const base = { capster: { id: 1, off_days: [] }, date: '2026-11-26', duration: 60, schedules: {} }
    assert.equal(isCapsterFree({ ...base, startMinutes: 600, busy: [{ capsterId: 1, start: 660, end: 720 }] }), true)
    assert.equal(isCapsterFree({ ...base, startMinutes: 600, busy: [{ capsterId: 1, start: 659, end: 720 }] }), false)
    assert.equal(isCapsterFree({ ...base, startMinutes: 600, busy: [{ capsterId: 2, start: 600, end: 660 }] }), true)
  })
})

describe('whitebox API boundary checks', () => {
  test('impossible ISO-shaped availability date is rejected before schedule lookup', async () => {
    const api = await startTestServer()
    try {
      const response = await api.get('/api/availability?date=2026-02-30&serviceId=haircut-dewasa')
      assert.equal(response.status, 400)
      assert.equal(response.body.error.code, 'invalid_date')
    } finally {
      await api.close()
    }
  })

  test('online booking persists the single serviceId contract even when an extra serviceIds field is sent', async () => {
    const api = await startTestServer({ otpRequired: false })
    try {
      const response = await api.post('/api/reservations', booking({
        date: '2026-11-26',
        time: '14:00',
        barberId: 'rizky',
        serviceId: 'haircut-dewasa',
        serviceIds: ['haircut-dewasa', 'premium-fade'],
      }))
      assert.equal(response.status, 201)
      const rows = await api.db.query(
        `SELECT l.slug FROM booking_layanan bl JOIN layanan l ON l.id_layanan=bl.id_layanan
          JOIN booking b ON b.id_booking=bl.id_booking WHERE b.kode_booking=$1`,
        [response.body.reservation.code],
      )
      assert.deepEqual(rows.rows.map((row) => row.slug), ['haircut-dewasa'])
    } finally {
      await api.close()
    }
  })
})

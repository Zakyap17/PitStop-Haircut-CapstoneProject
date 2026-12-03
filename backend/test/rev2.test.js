const { test, before, after, describe } = require('node:test')
const assert = require('node:assert/strict')
const { startTestServer, booking, nextPhone } = require('./helpers')
const { normalizePhone } = require('../src/lib/phone')

let api
before(async () => {
  api = await startTestServer({ limits: { write: 1000, access: 1000, nameLookup: 6 } })
})
after(async () => {
  await api.close()
})

describe('kode booking online berawalan BO', () => {
  test('kode lama PS tetap bisa dicari, kode baru BO bisa dicari dengan atau tanpa awalan', async () => {
    const phone = nextPhone()
    const created = await api.post('/api/reservations', booking({ time: '13:00', customerPhone: phone }))
    assert.equal(created.status, 201)
    const code = created.body.reservation.code
    assert.match(code, /^BO-\d{4}$/)
    const digits = code.slice(3)

    for (const input of [code, code.toLowerCase(), digits, ` BO ${digits} `]) {
      const found = await api.post('/api/reservations/lookup', { code: input, phone })
      assert.equal(found.status, 200, `cari dengan "${input}"`)
      assert.equal(found.body.reservation.code, code)
    }

    await api.db.query('UPDATE booking SET kode_booking = $1 WHERE kode_booking = $2', [`PS-${digits}`, code])
    for (const input of [`PS-${digits}`, `ps${digits}`, digits]) {
      const found = await api.post('/api/reservations/lookup', { code: input, phone })
      assert.equal(found.status, 200, `booking lama dicari dengan "${input}"`)
      assert.equal(found.body.reservation.code, `PS-${digits}`)
    }
    assert.equal((await api.post('/api/reservations/lookup', { code: `BO-${digits}`, phone })).status, 404, 'awalan yang tidak cocok tidak ditemukan')
  })
})

describe('nama otomatis dari nomor WhatsApp', () => {
  test('nomor yang pernah booking mengembalikan namanya, nomor lain tidak', async () => {
    const phone = nextPhone()
    assert.deepEqual((await api.post('/api/customer-name', { phone })).body, { name: null }, 'belum pernah bertransaksi')
    assert.equal((await api.post('/api/reservations', booking({ time: '14:00', customerPhone: phone, customerName: 'Citra Lestari' }))).status, 201)
    assert.deepEqual((await api.post('/api/customer-name', { phone })).body, { name: 'Citra Lestari' })
    // format nomor berbeda tetap dikenali, dan hanya nama yang dikembalikan
    const international = `+${normalizePhone(phone)}`
    assert.deepEqual((await api.post('/api/customer-name', { phone: international })).body, { name: 'Citra Lestari' })
  })

  test('pelanggan yang hanya punya booking dibatalkan tidak dikenali', async () => {
    const phone = nextPhone()
    const created = await api.post('/api/reservations', booking({ time: '15:00', customerPhone: phone, customerName: 'Dedi Kurniawan' }))
    assert.equal(created.status, 201)
    await api.db.query("UPDATE booking SET status_booking = 'dibatalkan' WHERE kode_booking = $1", [created.body.reservation.code])
    assert.deepEqual((await api.post('/api/customer-name', { phone })).body, { name: null })
  })

  test('nomor tidak valid ditolak atau dijawab kosong, dan percobaan berlebih dibatasi', async () => {
    assert.equal((await api.post('/api/customer-name', {})).status, 400)
    assert.deepEqual((await api.post('/api/customer-name', { phone: 'abc12345' })).body, { name: null })
    const statuses = []
    for (let i = 0; i < 6; i++) statuses.push((await api.post('/api/customer-name', { phone: '081200000000' })).status)
    assert.ok(statuses.includes(429), `harus kena batas, dapat ${statuses.join(',')}`)
  })
})

const { test, describe, before, after } = require('node:test')
const assert = require('node:assert/strict')
const { startTestServer, booking, nextPhone } = require('./helpers')

let api
before(async () => {
  api = await startTestServer({ limits: { write: 1000, access: 1000 } })
})
after(async () => {
  await api.close()
})

/** Membuat cabang kedua dan memindahkan satu kapster ke sana. */
async function secondBranch(capsterSlug) {
  const branch = (await api.db.query(`INSERT INTO cabang (nama_cabang, alamat) VALUES ('Cabang Dua', 'Jl. Kedua 2') RETURNING id_cabang::int AS id`)).rows[0]
  await api.db.query('UPDATE capster SET id_cabang = $1 WHERE slug = $2', [branch.id, capsterSlug])
  return branch.id
}

describe('cabang di web customer', () => {
  test('migrasi memindahkan semua data lama ke Cabang Utama', async () => {
    const { rows } = await api.db.query('SELECT count(*)::int AS n FROM capster WHERE id_cabang IS NULL')
    assert.equal(rows[0].n, 0)
    const branches = (await api.get('/api/catalog')).body.branches
    assert.equal(branches.length, 1)
    assert.equal(branches[0].name, 'Cabang Utama')
  })

  test('cabang nonaktif tidak tampil dan tidak bisa dipakai booking', async () => {
    const off = (await api.db.query(`INSERT INTO cabang (nama_cabang, status_aktif) VALUES ('Cabang Tutup', false) RETURNING id_cabang::int AS id`)).rows[0].id
    const names = (await api.get('/api/catalog')).body.branches.map((branch) => branch.name)
    assert.ok(!names.includes('Cabang Tutup'))
    const res = await api.get(`/api/availability?date=2026-11-26&serviceId=haircut-dewasa&branchId=${off}`)
    assert.equal(res.status, 409)
    assert.equal(res.body.error.code, 'branch_inactive')
    assert.equal((await api.get('/api/availability?date=2026-11-26&serviceId=haircut-dewasa&branchId=9999')).status, 404)
  })

  test('ketersediaan dan booking dibatasi ke kapster di cabang yang dipilih', async () => {
    const two = await secondBranch('bima')
    const all = (await api.get('/api/availability?date=2026-11-26&serviceId=haircut-dewasa')).body
    const only = (await api.get(`/api/availability?date=2026-11-26&serviceId=haircut-dewasa&branchId=${two}`)).body
    const at = (body) => body.slots.find((slot) => slot.time === '14:00').barbers
    assert.ok(at(all).includes('bima'))
    assert.deepEqual(at(only), ['bima'], 'hanya kapster di Cabang Dua')

    // Kapster Cabang Dua tidak bisa dipesan lewat Cabang Utama.
    const main = (await api.get('/api/catalog')).body.branches.find((branch) => branch.name === 'Cabang Utama').id
    const wrong = await api.post('/api/reservations', { ...booking({ barberId: 'bima', date: '2026-11-26', time: '14:00', customerPhone: nextPhone() }), branchId: main })
    assert.equal(wrong.status, 409)
    assert.equal(wrong.body.error.code, 'barber_other_branch')

    const ok = await api.post('/api/reservations', { ...booking({ barberId: 'any', date: '2026-11-26', time: '14:00', customerPhone: nextPhone() }), branchId: two })
    assert.equal(ok.status, 201)
    assert.equal(ok.body.reservation.barberId, 'bima', 'tanpa preferensi dipilihkan dari cabang itu')
    assert.equal(ok.body.reservation.branchName, 'Cabang Dua')
    const saved = (await api.db.query('SELECT id_cabang::int AS id FROM booking WHERE kode_booking = $1', [ok.body.reservation.code])).rows[0]
    assert.equal(saved.id, two, 'booking tercatat di cabangnya')
  })

  test('tanpa branchId perilaku lama tetap: capster dari cabang mana pun', async () => {
    const res = await api.post('/api/reservations', booking({ barberId: 'rizky', date: '2026-11-26', time: '15:00', customerPhone: nextPhone() }))
    assert.equal(res.status, 201)
    assert.ok(res.body.reservation.branchName)
  })
})

describe('ubah jadwal tetap di cabang yang sama', () => {
  test('kapster dari cabang lain ditolak, kapster cabang yang sama diterima', async () => {
    const created = await api.post('/api/reservations', booking({ barberId: 'rizky', date: '2026-11-27', time: '11:00', customerPhone: nextPhone() }))
    assert.equal(created.status, 201)
    const { code, customerPhone } = created.body.reservation
    assert.ok(created.body.reservation.branchId, 'booking membawa id cabang')

    // bima dipindahkan ke Cabang Dua oleh tes sebelumnya; rizky di Cabang Utama.
    const wrong = await api.post(`/api/reservations/${code}/reschedule`, { phone: customerPhone, barberId: 'bima', date: '2026-11-27', time: '12:00' })
    assert.equal(wrong.status, 409)
    assert.equal(wrong.body.error.code, 'barber_other_branch')

    const same = await api.post(`/api/reservations/${code}/reschedule`, { phone: customerPhone, barberId: 'rizky', date: '2026-11-27', time: '12:00' })
    assert.equal(same.status, 200)
    assert.equal(same.body.reservation.time, '12:00')
  })
})

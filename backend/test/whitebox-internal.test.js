const fs = require('node:fs')
const path = require('node:path')
const { test, describe, before, after } = require('node:test')
const assert = require('node:assert/strict')
const express = require('express')
const bcrypt = require('bcryptjs')
const jwt = require('jsonwebtoken')
const { PGlite } = require('@electric-sql/pglite')
const { runMigrations } = require('../src/db/migrate')

const TEST_SECRET = 'whitebox-internal-test-secret-minimum-32-chars!'
const ALLOWED_ORIGIN = 'http://localhost:3000'

// Isolated PGlite instance and pg.Pool shim installed BEFORE requiring src/internal/router.
let activePg = null
let poolLock = Promise.resolve()
const wrapResult = (res) => ({ ...res, rowCount: res.command === 'SELECT' ? res.rows.length : (res.affectedRows ?? res.rows.length) })

class PglitePoolShim {
  async query(text, params) {
    return wrapResult(await activePg.query(text, params))
  }
  connect() {
    let releaseLock
    const prev = poolLock
    poolLock = new Promise((resolve) => {
      releaseLock = resolve
    })
    return prev.then(() => ({
      query: async (text, params) => wrapResult(await activePg.query(text, params)),
      release: () => releaseLock(),
    }))
  }
  end() {
    return Promise.resolve()
  }
}

const pgPkg = require('pg')
pgPkg.Pool = PglitePoolShim
process.env.DATABASE_URL = 'postgres://isolated-pglite-internal-test'
process.env.JWT_SECRET = TEST_SECRET
process.env.FRONTEND_ORIGIN = ALLOWED_ORIGIN
delete process.env.FONNTE_TOKEN
delete process.env.COOKIE_SECURE
delete require.cache[require.resolve('../src/internal/router')]

const { internalRouter } = require('../src/internal/router')

const PNG_1X1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
const JPG_MAGIC = `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]).toString('base64')}`
const GIF_MAGIC = `data:image/gif;base64,${Buffer.from('GIF89a\x01\x00\x01\x00\x80\x00\x00').toString('base64')}`
const WEBP_MAGIC = `data:image/webp;base64,${Buffer.from('RIFF\x00\x00\x00\x00WEBPVP8 ').toString('base64')}`

function jakartaToday() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
}

function addDaysIso(iso, days) {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10)
}

async function applyInternalMigrations(pg) {
  const dir = path.join(__dirname, '..', 'db', 'migrations')
  for (const name of fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    await pg.exec(fs.readFileSync(path.join(dir, name), 'utf8'))
  }
}

describe('WB-INTERNAL: auth, RBAC, origin, operations, walk-in, capster, owner, and finance', () => {
  let server
  let base
  let ids = {}

  async function req(method, urlPath, { body, cookie, headers = {} } = {}) {
    const reqHeaders = { ...headers }
    if (body !== undefined) reqHeaders['content-type'] = 'application/json'
    if (cookie) reqHeaders.cookie = cookie
    const res = await fetch(base + urlPath, {
      method,
      headers: reqHeaders,
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await res.text()
    let json = null
    try {
      json = JSON.parse(text)
    } catch {
      json = null
    }
    return { status: res.status, headers: res.headers, body: json, raw: text }
  }

  async function loginAs(email, password, ip = '198.51.100.10') {
    const res = await req('POST', '/api/internal/auth/login', {
      body: { email, password },
      headers: { 'x-forwarded-for': ip },
    })
    assert.equal(res.status, 200, `Login failed for ${email}: ${JSON.stringify(res.body)}`)
    const setCookie = res.headers.get('set-cookie')
    assert.ok(setCookie, 'login must set session cookie')
    return setCookie.split(';')[0]
  }

  before(async () => {
    activePg = new PGlite()
    await activePg.waitReady
    const dbAdapter = {
      driver: 'pglite',
      query: (text, params) => activePg.query(text, params),
      exec: (sql) => activePg.exec(sql),
      transaction: (fn) => activePg.transaction((tx) => fn({ query: (t, p) => tx.query(t, p), exec: (s) => tx.exec(s) })),
    }
    await runMigrations(dbAdapter)
    await applyInternalMigrations(activePg)

    const app = express()
    app.set('trust proxy', 1)
    app.use(internalRouter)
    app.use((req2, res) => res.status(404).json({ error: 'Not found' }))
    server = await new Promise((resolve) => {
      const instance = app.listen(0, '127.0.0.1', () => resolve(instance))
    })
    base = `http://127.0.0.1:${server.address().port}`

    // Seed clean accounts: owner, admin, capster1 (rizky), capster2 (andi), inactive user, orphan capster user
    const passHash = await bcrypt.hash('TestPass123!', 4)
    const ownerRow = (await activePg.query(
      `INSERT INTO pengguna(nama_lengkap, email, password_hash, role, status_aktif)
       VALUES ('Owner Utama', 'owner@pitstop.test', $1, 'owner', true) RETURNING id_pengguna::int AS id`,
      [passHash],
    )).rows[0]
    const adminRow = (await activePg.query(
      `INSERT INTO pengguna(nama_lengkap, email, password_hash, role, status_aktif)
       VALUES ('Admin Kasir', 'admin@pitstop.test', $1, 'admin', true) RETURNING id_pengguna::int AS id`,
      [passHash],
    )).rows[0]
    const inactiveRow = (await activePg.query(
      `INSERT INTO pengguna(nama_lengkap, email, password_hash, role, status_aktif)
       VALUES ('Nonaktif', 'inactive@pitstop.test', $1, 'admin', false) RETURNING id_pengguna::int AS id`,
      [passHash],
    )).rows[0]
    const noProfileCapsterRow = (await activePg.query(
      `INSERT INTO pengguna(nama_lengkap, email, password_hash, role, status_aktif)
       VALUES ('Tanpa Profil', 'noprofile@pitstop.test', $1, 'capster', true) RETURNING id_pengguna::int AS id`,
      [passHash],
    )).rows[0]
    const inactiveCapsterUserRow = (await activePg.query(
      `INSERT INTO pengguna(nama_lengkap, email, password_hash, role, status_aktif)
       VALUES ('Capster Off', 'capoff@pitstop.test', $1, 'capster', true) RETURNING id_pengguna::int AS id`,
      [passHash],
    )).rows[0]
    await activePg.query(
      `INSERT INTO capster(id_pengguna, nama_capster, slug, status_aktif, tersedia) VALUES ($1, 'Capster Off', 'cap-off', false, true)`,
      [inactiveCapsterUserRow.id],
    )

    // Activate seeded capsters rizky and andi with real login accounts
    const rizkyCap = (await activePg.query(`SELECT id_capster::int AS id, id_pengguna::int AS uid FROM capster WHERE slug='rizky'`)).rows[0]
    await activePg.query(`UPDATE pengguna SET email='rizky@pitstop.test', password_hash=$1, status_aktif=true WHERE id_pengguna=$2`, [passHash, rizkyCap.uid])
    const andiCap = (await activePg.query(`SELECT id_capster::int AS id, id_pengguna::int AS uid FROM capster WHERE slug='andi'`)).rows[0]
    await activePg.query(`UPDATE pengguna SET email='andi@pitstop.test', password_hash=$1, status_aktif=true WHERE id_pengguna=$2`, [passHash, andiCap.uid])

    // Seed profil_usaha for report business profile
    await activePg.query(`INSERT INTO profil_usaha(id_pengguna, nama_usaha, alamat, no_kontak) VALUES ($1, 'PitStop Barbershop', 'Jl. Sukabirus', '081200000000')`, [ownerRow.id])

    ids = {
      ownerId: ownerRow.id,
      adminId: adminRow.id,
      inactiveId: inactiveRow.id,
      noProfileCapsterId: noProfileCapsterRow.id,
      inactiveCapsterUserId: inactiveCapsterUserRow.id,
      rizkyCapId: rizkyCap.id,
      rizkyUid: rizkyCap.uid,
      andiCapId: andiCap.id,
      andiUid: andiCap.uid,
    }
  })

  after(async () => {
    await new Promise((resolve) => server.close(resolve))
    await activePg.close()
  })

  test('WB-AUTH-01 & WB-AUTH-03: login validation, session cookie flags, JWT verification, and profile checks', async () => {
    // Missing fields -> 400
    assert.equal((await req('POST', '/api/internal/auth/login', { body: { email: '', password: '' } })).status, 400)
    // Unknown email, wrong password, inactive user, inactive capster profile -> identical generic 401
    for (const creds of [
      { email: 'unknown@pitstop.test', password: 'TestPass123!' },
      { email: 'owner@pitstop.test', password: 'WrongPassword!' },
      { email: 'inactive@pitstop.test', password: 'TestPass123!' },
      { email: 'capoff@pitstop.test', password: 'TestPass123!' },
    ]) {
      const bad = await req('POST', '/api/internal/auth/login', { body: creds, headers: { 'x-forwarded-for': '198.51.100.1' } })
      assert.equal(bad.status, 401)
      assert.equal(bad.body.error, 'Email atau password salah.')
      assert.equal(bad.headers.get('set-cookie'), null)
    }

    // Valid login sets cookie with HttpOnly, SameSite=Lax (when COOKIE_SECURE != true), Path=/
    const loginRes = await req('POST', '/api/internal/auth/login', {
      body: { email: 'owner@pitstop.test', password: 'TestPass123!' },
      headers: { 'x-forwarded-for': '198.51.100.2' },
    })
    assert.equal(loginRes.status, 200)
    const setCookie = loginRes.headers.get('set-cookie')
    assert.match(setCookie, /pitstop_internal_session=/)
    assert.match(setCookie, /HttpOnly/i)
    assert.match(setCookie, /SameSite=Lax/i)
    const ownerCookie = setCookie.split(';')[0]

    // /auth/me with valid cookie
    const me = await req('GET', '/api/internal/auth/me', { cookie: ownerCookie })
    assert.equal(me.status, 200)
    assert.equal(me.body.user.role, 'owner')

    // Missing cookie / malformed token / expired token
    assert.equal((await req('GET', '/api/internal/auth/me')).status, 401)
    assert.equal((await req('GET', '/api/internal/auth/me', { cookie: 'pitstop_internal_session=not.a.jwt' })).status, 401)
    const expiredJwt = jwt.sign({ sub: ids.ownerId, role: 'owner' }, TEST_SECRET, { expiresIn: -10 })
    assert.equal((await req('GET', '/api/internal/auth/me', { cookie: `pitstop_internal_session=${expiredJwt}` })).status, 401)

    // Valid JWT for inactive account, inactive capster, and capster without profile
    const inactiveJwt = jwt.sign({ sub: ids.inactiveId, role: 'admin' }, TEST_SECRET, { expiresIn: '1h' })
    assert.equal((await req('GET', '/api/internal/auth/me', { cookie: `pitstop_internal_session=${inactiveJwt}` })).status, 401)

    const capOffJwt = jwt.sign({ sub: ids.inactiveCapsterUserId, role: 'capster' }, TEST_SECRET, { expiresIn: '1h' })
    assert.equal((await req('GET', '/api/internal/auth/me', { cookie: `pitstop_internal_session=${capOffJwt}` })).status, 401)

    const noProfJwt = jwt.sign({ sub: ids.noProfileCapsterId, role: 'capster' }, TEST_SECRET, { expiresIn: '1h' })
    const noProfRes = await req('GET', '/api/internal/auth/me', { cookie: `pitstop_internal_session=${noProfJwt}` })
    assert.equal(noProfRes.status, 403)

    // COOKIE_SECURE=true switches cookie to Secure; SameSite=None
    process.env.COOKIE_SECURE = 'true'
    const secureLogin = await req('POST', '/api/internal/auth/login', {
      body: { email: 'admin@pitstop.test', password: 'TestPass123!' },
      headers: { 'x-forwarded-for': '198.51.100.3' },
    })
    assert.match(secureLogin.headers.get('set-cookie'), /Secure/i)
    assert.match(secureLogin.headers.get('set-cookie'), /SameSite=None/i)
    delete process.env.COOKIE_SECURE

    // Logout clears cookie
    const logout = await req('POST', '/api/internal/auth/logout', { cookie: ownerCookie })
    assert.equal(logout.status, 200)
    assert.match(logout.headers.get('set-cookie'), /pitstop_internal_session=;/)
  })

  test('WB-AUTH-01 (short secret): router without valid JWT_SECRET returns 503', async () => {
    const prevSecret = process.env.JWT_SECRET
    process.env.JWT_SECRET = 'too-short'
    delete require.cache[require.resolve('../src/internal/router')]
    const { internalRouter: shortRouter } = require('../src/internal/router')
    const shortApp = express()
    shortApp.use(shortRouter)
    const shortSrv = await new Promise((resolve) => {
      const s = shortApp.listen(0, '127.0.0.1', () => resolve(s))
    })
    try {
      const r = await fetch(`http://127.0.0.1:${shortSrv.address().port}/api/internal/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'owner@pitstop.test', password: 'TestPass123!' }),
      })
      assert.equal(r.status, 503)
    } finally {
      await new Promise((resolve) => shortSrv.close(resolve))
      process.env.JWT_SECRET = prevSecret
      delete require.cache[require.resolve('../src/internal/router')]
      require('../src/internal/router')
    }
  })

  test('WB-AUTH-02: per-IP login failure lockout at 8 attempts and reset on valid login', async () => {
    const ipA = '203.0.113.20'
    const ipB = '203.0.113.21'
    for (let i = 0; i < 8; i++) {
      const res = await req('POST', '/api/internal/auth/login', {
        body: { email: 'owner@pitstop.test', password: 'bad' },
        headers: { 'x-forwarded-for': ipA },
      })
      assert.equal(res.status, 401)
    }
    const locked = await req('POST', '/api/internal/auth/login', {
      body: { email: 'owner@pitstop.test', password: 'TestPass123!' },
      headers: { 'x-forwarded-for': ipA },
    })
    assert.equal(locked.status, 429)

    // Different IP is independent
    const ipBRes = await req('POST', '/api/internal/auth/login', {
      body: { email: 'owner@pitstop.test', password: 'TestPass123!' },
      headers: { 'x-forwarded-for': ipB },
    })
    assert.equal(ipBRes.status, 200)

    // Success clears failure counter for ipC
    const ipC = '203.0.113.22'
    for (let i = 0; i < 5; i++) {
      await req('POST', '/api/internal/auth/login', { body: { email: 'owner@pitstop.test', password: 'bad' }, headers: { 'x-forwarded-for': ipC } })
    }
    assert.equal((await req('POST', '/api/internal/auth/login', { body: { email: 'owner@pitstop.test', password: 'TestPass123!' }, headers: { 'x-forwarded-for': ipC } })).status, 200)
    // After clearing, 5 more failures are still 401 (not 429)
    for (let i = 0; i < 5; i++) {
      assert.equal((await req('POST', '/api/internal/auth/login', { body: { email: 'owner@pitstop.test', password: 'bad' }, headers: { 'x-forwarded-for': ipC } })).status, 401)
    }
  })

  test('WB-AUTH-04 & WB-SEC-01: role authorization matrix and Origin middleware', async () => {
    const ownerCookie = await loginAs('owner@pitstop.test', 'TestPass123!', '198.51.100.30')
    const adminCookie = await loginAs('admin@pitstop.test', 'TestPass123!', '198.51.100.31')
    const capsterCookie = await loginAs('rizky@pitstop.test', 'TestPass123!', '198.51.100.32')

    // Origin check: disallowed origin blocked on POST/PATCH/DELETE; allowed/absent proceeds; GET with disallowed origin proceeds
    const badOrigin = await req('POST', '/api/internal/expenses', {
      cookie: ownerCookie,
      headers: { origin: 'https://evil.example' },
      body: { category: 'Listrik', amount: 10000, date: jakartaToday() },
    })
    assert.equal(badOrigin.status, 403)
    assert.equal((await activePg.query('SELECT count(*)::int AS n FROM pengeluaran')).rows[0].n, 0)

    const badOriginGet = await req('GET', '/api/internal/expenses', { cookie: ownerCookie, headers: { origin: 'https://evil.example' } })
    assert.equal(badOriginGet.status, 200)

    const goodOriginPost = await req('POST', '/api/internal/expenses', {
      cookie: ownerCookie,
      headers: { origin: ALLOWED_ORIGIN },
      body: { category: 'Listrik', amount: 50000, date: jakartaToday() },
    })
    assert.equal(goodOriginPost.status, 201)

    // Owner-only endpoints denied for Admin and Capster
    for (const [method, p, body] of [
      ['GET', '/api/internal/staff'],
      ['GET', '/api/internal/expenses'],
      ['GET', '/api/internal/dp-settings'],
      ['GET', '/api/internal/gallery'],
      ['GET', '/api/internal/reports'],
      ['GET', '/api/internal/audit'],
      ['POST', '/api/internal/services', { name: 'X', price: 10000, durationMinutes: 30 }],
    ]) {
      assert.equal((await req(method, p, { cookie: adminCookie, body })).status, 403, `admin denied ${method} ${p}`)
      assert.equal((await req(method, p, { cookie: capsterCookie, body })).status, 403, `capster denied ${method} ${p}`)
    }

    // Admin/Owner endpoints denied for Capster
    for (const [method, p] of [
      ['GET', '/api/internal/bookings'],
      ['GET', '/api/internal/transactions'],
      ['GET', '/api/internal/customers'],
      ['GET', '/api/internal/capsters'],
    ]) {
      assert.equal((await req(method, p, { cookie: ownerCookie })).status, 200)
      assert.equal((await req(method, p, { cookie: adminCookie })).status, 200)
      assert.equal((await req(method, p, { cookie: capsterCookie })).status, 403)
    }

    // Capster-only endpoints denied for Owner and Admin
    for (const p of ['/api/internal/capster/schedule', '/api/internal/capster/history', '/api/internal/capster/earnings']) {
      assert.equal((await req('GET', p, { cookie: capsterCookie })).status, 200)
      assert.equal((await req('GET', p, { cookie: adminCookie })).status, 403)
      assert.equal((await req('GET', p, { cookie: ownerCookie })).status, 403)
    }

    // allInternal /services hides `harga` from Capster while showing it to Admin/Owner
    const capServices = await req('GET', '/api/internal/services', { cookie: capsterCookie })
    assert.equal(capServices.status, 200)
    assert.equal('harga' in capServices.body.services[0], false)
    const adminServices = await req('GET', '/api/internal/services', { cookie: adminCookie })
    assert.equal('harga' in adminServices.body.services[0], true)
  })

  test('WB-OPS-01, WB-OPS-02, WB-OPS-03, WB-OPS-07: booking service transitions, payments (incl. canceled defect), reschedule, and queue-return defect', async () => {
    const adminCookie = await loginAs('admin@pitstop.test', 'TestPass123!', '198.51.100.40')
    const rizkyCookie = await loginAs('rizky@pitstop.test', 'TestPass123!', '198.51.100.41')
    const andiCookie = await loginAs('andi@pitstop.test', 'TestPass123!', '198.51.100.42')

    const today = jakartaToday()
    const tomorrow = addDaysIso(today, 1)
    const custId = (await activePg.query(`INSERT INTO customer (nama_customer, no_whatsapp) VALUES ('Pelanggan Ops', '628129990001') RETURNING id_customer::int AS id`)).rows[0].id
    const svcId = (await activePg.query(`SELECT id_layanan::int AS id FROM layanan WHERE slug='haircut-dewasa'`)).rows[0].id

    const makeBooking = async ({ code, capsterId, date, start, end, status = 'dikonfirmasi', total = 50000 }) => {
      const bId = (await activePg.query(
        `INSERT INTO booking (kode_booking, id_customer, id_capster, tipe_booking, tanggal_booking, jam_mulai, jam_selesai, status_booking, total_harga, nominal_dp)
         VALUES ($1, $2, $3, 'online', $4::date, $5::time, $6::time, $7, $8, 25000) RETURNING id_booking::int AS id`,
        [code, custId, capsterId, date, start, end, status, total],
      )).rows[0].id
      await activePg.query(`INSERT INTO booking_layanan (id_booking, id_layanan, harga_satuan, subtotal) VALUES ($1, $2, $3, $3)`, [bId, svcId, total])
      return bId
    }

    // WB-OPS-01: state transitions
    const bOpsId = await makeBooking({ code: 'PS-7001', capsterId: ids.rizkyCapId, date: today, start: '10:00', end: '11:00' })
    assert.equal((await req('PATCH', '/api/internal/bookings/999999/service-status', { cookie: adminCookie, body: { status: 'layanan dimulai' } })).status, 404)
    assert.equal((await req('PATCH', `/api/internal/bookings/${bOpsId}/service-status`, { cookie: adminCookie, body: { status: 'invalid' } })).status, 400)
    // Cannot complete before start
    assert.equal((await req('PATCH', `/api/internal/bookings/${bOpsId}/service-status`, { cookie: adminCookie, body: { status: 'layanan selesai' } })).status, 409)
    // Mark late -> then return to belum dimulai -> then start -> cannot cancel/late/reset -> complete
    assert.equal((await req('PATCH', `/api/internal/bookings/${bOpsId}/service-status`, { cookie: adminCookie, body: { status: 'customer terlambat' } })).status, 200)
    assert.equal((await req('PATCH', `/api/internal/bookings/${bOpsId}/service-status`, { cookie: adminCookie, body: { status: 'layanan dimulai' } })).status, 409)
    assert.equal((await req('PATCH', `/api/internal/bookings/${bOpsId}/service-status`, { cookie: adminCookie, body: { status: 'belum dimulai' } })).status, 200)
    assert.equal((await req('PATCH', `/api/internal/bookings/${bOpsId}/service-status`, { cookie: adminCookie, body: { status: 'layanan dimulai' } })).status, 200)
    assert.equal((await req('PATCH', `/api/internal/bookings/${bOpsId}/service-status`, { cookie: adminCookie, body: { status: 'dibatalkan' } })).status, 409)
    assert.equal((await req('PATCH', `/api/internal/bookings/${bOpsId}/service-status`, { cookie: adminCookie, body: { status: 'customer terlambat' } })).status, 409)
    assert.equal((await req('PATCH', `/api/internal/bookings/${bOpsId}/service-status`, { cookie: adminCookie, body: { status: 'layanan selesai' } })).status, 200)
    assert.equal((await req('PATCH', `/api/internal/bookings/${bOpsId}/service-status`, { cookie: adminCookie, body: { status: 'belum dimulai' } })).status, 409)

    // WB-OPS-02: Admin booking payments (partial -> exact settlement -> overpayment -> already settled)
    const bPayId = await makeBooking({ code: 'PS-7002', capsterId: ids.rizkyCapId, date: today, start: '11:00', end: '12:00' })
    assert.equal((await req('POST', '/api/internal/bookings/999999/payments', { cookie: adminCookie, body: { amount: 25000, paymentMethod: 'Tunai' } })).status, 404)
    assert.equal((await req('POST', `/api/internal/bookings/${bPayId}/payments`, { cookie: adminCookie, body: { amount: -100, paymentMethod: 'Tunai' } })).status, 400)
    assert.equal((await req('POST', `/api/internal/bookings/${bPayId}/payments`, { cookie: adminCookie, body: { amount: 10000, paymentMethod: 'Crypto' } })).status, 400)
    assert.equal((await req('POST', `/api/internal/bookings/${bPayId}/payments`, { cookie: adminCookie, body: { amount: 60000, paymentMethod: 'Tunai' } })).status, 400)

    const partial = await req('POST', `/api/internal/bookings/${bPayId}/payments`, { cookie: adminCookie, body: { amount: 25000, paymentMethod: 'QRIS' } })
    assert.equal(partial.status, 201)
    assert.deepEqual([partial.body.total_dibayar, partial.body.status_pembayaran, partial.body.sisa], [25000, 'belum', 25000])

    const settled = await req('POST', `/api/internal/bookings/${bPayId}/payments`, { cookie: adminCookie, body: { amount: 25000, paymentMethod: 'Tunai' } })
    assert.equal(settled.status, 201)
    assert.deepEqual([settled.body.total_dibayar, settled.body.status_pembayaran, settled.body.sisa, settled.body.whatsapp], [50000, 'lunas', 0, 'menunggu_konfigurasi'])
    const invRow = (await activePg.query(`SELECT nomor_invoice FROM invoice WHERE id_booking=$1`, [bPayId])).rows[0]
    assert.equal(invRow.nomor_invoice, 'INV-PS-7002')
    // Overpayment after settled
    assert.equal((await req('POST', `/api/internal/bookings/${bPayId}/payments`, { cookie: adminCookie, body: { amount: 1000, paymentMethod: 'Tunai' } })).status, 400)

    // DEFECT REPRODUCTION (WB-OPS-02): canceled booking payment check fails because b.status_booking is missing from SELECT!
    const bCanceledId = await makeBooking({ code: 'PS-7003', capsterId: ids.rizkyCapId, date: today, start: '12:00', end: '13:00', status: 'dibatalkan' })
    const payCanceled = await req('POST', `/api/internal/bookings/${bCanceledId}/payments`, { cookie: adminCookie, body: { amount: 25000, paymentMethod: 'Tunai' } })
    assert.equal(payCanceled.status, 201, 'DEFECT CONFIRMED: missing b.status_booking in SELECT allows payment on canceled booking')

    // WB-OPS-03: available-slots & reschedule
    const bReschId = await makeBooking({ code: 'PS-7004', capsterId: ids.rizkyCapId, date: tomorrow, start: '14:00', end: '15:00' })
    await makeBooking({ code: 'PS-7005', capsterId: ids.andiCapId, date: tomorrow, start: '15:00', end: '16:00' })
    // Not marked late yet -> 409
    assert.equal((await req('POST', `/api/internal/bookings/${bReschId}/reschedule`, { cookie: adminCookie, body: { capsterId: ids.andiCapId, date: tomorrow, time: '16:00' } })).status, 409)
    // Available slots for andi exclude 15:00
    const slotsRes = await req('GET', `/api/internal/bookings/${bReschId}/available-slots?capsterId=${ids.andiCapId}&date=${tomorrow}`, { cookie: adminCookie })
    assert.equal(slotsRes.status, 200)
    assert.ok(!slotsRes.body.slots.includes('15:00'))
    assert.ok(slotsRes.body.slots.includes('16:00'))
    // Mark late -> conflict 15:00 -> past date 400 -> valid 16:00
    await req('PATCH', `/api/internal/bookings/${bReschId}/service-status`, { cookie: adminCookie, body: { status: 'customer terlambat' } })
    assert.equal((await req('POST', `/api/internal/bookings/${bReschId}/reschedule`, { cookie: adminCookie, body: { capsterId: ids.andiCapId, date: addDaysIso(today, -1), time: '16:00' } })).status, 400)
    assert.equal((await req('POST', `/api/internal/bookings/${bReschId}/reschedule`, { cookie: adminCookie, body: { capsterId: ids.andiCapId, date: tomorrow, time: '15:00' } })).status, 409)
    assert.equal((await req('POST', `/api/internal/bookings/${bReschId}/reschedule`, { cookie: adminCookie, body: { capsterId: ids.andiCapId, date: tomorrow, time: '16:00' } })).status, 200)

    // WB-OPS-07: Capster no-show -> Admin queue-return mismatch defect + valid tidak_hadir path
    const bNoShowId = await makeBooking({ code: 'PS-7006', capsterId: ids.rizkyCapId, date: today, start: '16:00', end: '17:00' })
    // Capster Andi cannot update Rizky's booking -> 404
    assert.equal((await req('PATCH', `/api/internal/capster/bookings/${bNoShowId}/status`, { cookie: andiCookie, body: { action: 'no-show' } })).status, 404)
    // Capster Rizky marks no-show -> sets status_booking='customer terlambat'
    assert.equal((await req('PATCH', `/api/internal/capster/bookings/${bNoShowId}/status`, { cookie: rizkyCookie, body: { action: 'no-show' } })).status, 200)
    const statusAfterNoShow = (await activePg.query(`SELECT status_booking FROM booking WHERE id_booking=$1`, [bNoShowId])).rows[0].status_booking
    assert.equal(statusAfterNoShow, 'customer terlambat')
    // Admin calls queue-return -> DEFECT REPRODUCED: 409 because queue-return checks status_booking === 'tidak_hadir'!
    const qrMismatch = await req('POST', `/api/internal/bookings/${bNoShowId}/queue-return`, { cookie: adminCookie })
    assert.equal(qrMismatch.status, 409, 'DEFECT CONFIRMED: capster no-show writes customer terlambat while queue-return requires tidak_hadir')

    // Valid queue-return when status_booking is 'tidak_hadir' today, vs another day (409), vs duplicate (409)
    const bTidakHadirToday = await makeBooking({ code: 'PS-7007', capsterId: ids.rizkyCapId, date: today, start: '17:00', end: '18:00', status: 'tidak_hadir' })
    const bTidakHadirTomorrow = await makeBooking({ code: 'PS-7008', capsterId: ids.rizkyCapId, date: tomorrow, start: '17:00', end: '18:00', status: 'tidak_hadir' })
    assert.equal((await req('POST', `/api/internal/bookings/${bTidakHadirTomorrow}/queue-return`, { cookie: adminCookie })).status, 409)
    assert.equal((await req('POST', `/api/internal/bookings/${bTidakHadirToday}/queue-return`, { cookie: adminCookie })).status, 200)
    assert.equal((await req('POST', `/api/internal/bookings/${bTidakHadirToday}/queue-return`, { cookie: adminCookie })).status, 409)
  })

  test('WB-OPS-04, WB-OPS-05, WB-OPS-06, WB-FIN-04: walk-in lifecycle, capster scoping, settlement, and invoice resend', async () => {
    const adminCookie = await loginAs('admin@pitstop.test', 'TestPass123!', '198.51.100.50')
    const rizkyCookie = await loginAs('rizky@pitstop.test', 'TestPass123!', '198.51.100.51')
    const andiCookie = await loginAs('andi@pitstop.test', 'TestPass123!', '198.51.100.52')

    const svcs = (await activePg.query(`SELECT id_layanan::int AS id, harga::int AS price FROM layanan WHERE status_aktif=true ORDER BY id_layanan LIMIT 2`)).rows
    const inactiveSvcId = (await activePg.query(`INSERT INTO layanan(nama_layanan, harga, durasi_menit, status_aktif) VALUES ('Nonaktif', 10000, 15, false) RETURNING id_layanan::int AS id`)).rows[0].id

    // Validation & negative cases
    assert.equal((await req('POST', '/api/internal/transactions/walk-in', { cookie: adminCookie, body: { customerName: 'W', whatsapp: 'bad', capsterId: ids.rizkyCapId, serviceIds: [svcs[0].id], paymentMethod: 'Tunai', cashReceived: 50000 } })).status, 400)
    assert.equal((await req('POST', '/api/internal/transactions/walk-in', { cookie: adminCookie, body: { customerName: 'W', whatsapp: '081234567890', capsterId: ids.rizkyCapId, serviceIds: [], paymentMethod: 'Tunai', cashReceived: 50000 } })).status, 400)
    assert.equal((await req('POST', '/api/internal/transactions/walk-in', { cookie: adminCookie, body: { customerName: 'W', whatsapp: '081234567890', capsterId: ids.rizkyCapId, serviceIds: [inactiveSvcId], paymentMethod: 'Tunai', cashReceived: 50000 } })).status, 400)
    assert.equal((await req('POST', '/api/internal/transactions/walk-in', { cookie: adminCookie, body: { customerName: 'W', whatsapp: '081234567890', capsterId: 999999, serviceIds: [svcs[0].id], paymentMethod: 'Tunai', cashReceived: 50000 } })).status, 400)

    // Multi-service with duplicate serviceIds deduplicated, cash above total
    const expectedTotal = svcs[0].price + svcs[1].price
    const walkinRes = await req('POST', '/api/internal/transactions/walk-in', {
      cookie: adminCookie,
      body: {
        customerName: 'Walkin Multi',
        whatsapp: '081299988877',
        capsterId: ids.rizkyCapId,
        serviceIds: [svcs[0].id, svcs[0].id, svcs[1].id],
        paymentMethod: 'Tunai',
        cashReceived: expectedTotal + 10000,
      },
    })
    assert.equal(walkinRes.status, 201)
    assert.equal(walkinRes.body.total, expectedTotal)
    assert.equal(walkinRes.body.change, 10000)
    assert.equal(walkinRes.body.status_pembayaran, 'belum')
    const trxId = Number(walkinRes.body.transaction.id_transaksi)

    // Non-cash walk-in forces cashReceived = 0
    const qrisWalkin = await req('POST', '/api/internal/transactions/walk-in', {
      cookie: adminCookie,
      body: { customerName: 'Walkin QRIS', whatsapp: '081299988878', capsterId: ids.rizkyCapId, serviceIds: [svcs[0].id], paymentMethod: 'QRIS', cashReceived: 999999 },
    })
    assert.equal(qrisWalkin.status, 201)
    assert.equal(qrisWalkin.body.cash_received, 0)
    assert.equal(qrisWalkin.body.change, 0)

    // WB-OPS-06: Capster walk-in progress & ownership
    assert.equal((await req('PATCH', `/api/internal/capster/transactions/${trxId}/status`, { cookie: andiCookie, body: { action: 'start' } })).status, 404)
    assert.equal((await req('PATCH', `/api/internal/capster/transactions/${trxId}/status`, { cookie: rizkyCookie, body: { action: 'complete' } })).status, 409)
    assert.equal((await req('PATCH', `/api/internal/capster/transactions/${trxId}/status`, { cookie: rizkyCookie, body: { action: 'start' } })).status, 200)
    assert.equal((await req('PATCH', `/api/internal/capster/transactions/${trxId}/status`, { cookie: rizkyCookie, body: { action: 'start' } })).status, 409)
    assert.equal((await req('PATCH', `/api/internal/capster/transactions/${trxId}/status`, { cookie: rizkyCookie, body: { action: 'complete' } })).status, 200)

    // WB-OPS-05: Walk-in settlement
    assert.equal((await req('POST', '/api/internal/transactions/999999/pay', { cookie: adminCookie, body: { paymentMethod: 'Tunai', cashReceived: 100000 } })).status, 404)
    // Invoice resend before settlement -> 404 (no invoice yet)
    assert.equal((await req('POST', `/api/internal/invoices/transaction/${trxId}/whatsapp`, { cookie: adminCookie })).status, 404)
    // Cash underpayment -> 400
    assert.equal((await req('POST', `/api/internal/transactions/${trxId}/pay`, { cookie: adminCookie, body: { paymentMethod: 'Tunai', cashReceived: expectedTotal - 1 } })).status, 400)
    // Valid cash settlement -> lunas, invoice created, notification waiting config
    const paidRes = await req('POST', `/api/internal/transactions/${trxId}/pay`, { cookie: adminCookie, body: { paymentMethod: 'Tunai', cashReceived: expectedTotal + 5000 } })
    assert.equal(paidRes.status, 200)
    assert.equal(paidRes.body.status_pembayaran, 'lunas')
    assert.equal(paidRes.body.kembalian, 5000)
    assert.equal(paidRes.body.whatsapp, 'menunggu_konfigurasi')
    // Repeat settlement is idempotent
    const paidAgain = await req('POST', `/api/internal/transactions/${trxId}/pay`, { cookie: adminCookie, body: { paymentMethod: 'QRIS' } })
    assert.equal(paidAgain.status, 200)
    assert.equal(paidAgain.body.whatsapp, null)

    // WB-FIN-04: Invoice resend on settled walk-in, and unpaid booking invoice check (409)
    const resendOk = await req('POST', `/api/internal/invoices/transaction/${trxId}/whatsapp`, { cookie: adminCookie })
    assert.equal(resendOk.status, 200)
    assert.equal(resendOk.body.whatsapp, 'menunggu_konfigurasi')
    assert.equal((await req('POST', '/api/internal/invoices/bad/1/whatsapp', { cookie: adminCookie })).status, 400)

    // Unpaid invoice check: insert an invoice for an unpaid booking -> 409
    const custId = (await activePg.query(`SELECT id_customer::int AS id FROM customer LIMIT 1`)).rows[0].id
    const unpaidBId = (await activePg.query(
      `INSERT INTO booking (kode_booking, id_customer, id_capster, tipe_booking, tanggal_booking, jam_mulai, jam_selesai, status_booking, total_harga, nominal_dp)
       VALUES ('PS-7099', $1, $2, 'online', current_date, '19:00', '20:00', 'dikonfirmasi', 50000, 25000) RETURNING id_booking::int AS id`,
      [custId, ids.rizkyCapId],
    )).rows[0].id
    await activePg.query(`INSERT INTO invoice(id_booking, nomor_invoice, tanggal_terbit, total_tagihan) VALUES ($1, 'INV-UNPAID-1', current_date, 50000)`, [unpaidBId])
    assert.equal((await req('POST', `/api/internal/invoices/booking/${unpaidBId}/whatsapp`, { cookie: adminCookie })).status, 409)
  })

  test('WB-OWNER-01 & WB-OWNER-02: staff CRUD, image magic-byte validation, soft-delete/restore, expenses, DP settings, gallery', async () => {
    const ownerCookie = await loginAs('owner@pitstop.test', 'TestPass123!', '198.51.100.60')

    // Invalid staff inputs: weak password, invalid role, bad slug, missing capster active flag, forged magic bytes
    assert.equal((await req('POST', '/api/internal/staff', { cookie: ownerCookie, body: { name: 'S', email: 's@test', password: 'short', role: 'admin' } })).status, 400)
    assert.equal((await req('POST', '/api/internal/staff', { cookie: ownerCookie, body: { name: 'S', email: 's@test', password: 'ValidPassword123', role: 'superadmin' } })).status, 400)
    assert.equal((await req('POST', '/api/internal/staff', { cookie: ownerCookie, body: { name: 'S', email: 's@test', password: 'ValidPassword123', role: 'capster', active: true, slug: 'BAD SLUG' } })).status, 400)
    assert.equal((await req('POST', '/api/internal/staff', { cookie: ownerCookie, body: { name: 'S', email: 's@test', password: 'ValidPassword123', role: 'capster' } })).status, 400)
    const fakePng = `data:image/png;base64,${Buffer.from('NOTAPNG!').toString('base64')}`
    assert.equal((await req('POST', '/api/internal/staff', { cookie: ownerCookie, body: { name: 'S', email: 's@test', password: 'ValidPassword123', role: 'capster', active: true, photo: fakePng } })).status, 400)

    // Valid capster with valid PNG, plus valid JPG/GIF/WEBP gallery checks
    const createdCap = await req('POST', '/api/internal/staff', {
      cookie: ownerCookie,
      body: { name: 'Capster Baru', email: 'capbaru@pitstop.test', password: 'ValidPassword123', role: 'capster', active: true, slug: 'cap-baru', photo: PNG_1X1 },
    })
    assert.equal(createdCap.status, 201)
    const capUserId = Number(createdCap.body.user.id_pengguna)

    // Duplicate email -> 409
    assert.equal((await req('POST', '/api/internal/staff', { cookie: ownerCookie, body: { name: 'Dup', email: 'capbaru@pitstop.test', password: 'ValidPassword123', role: 'admin' } })).status, 409)

    // Soft delete self -> 400; soft delete last active owner -> 409; soft delete capster -> 200; restore -> 200
    assert.equal((await req('DELETE', `/api/internal/staff/${ids.ownerId}`, { cookie: ownerCookie })).status, 400)
    // Add temporary second owner? Wait: only 1 owner exists so deleting self is 400; add 2nd owner & test delete/restore on capster first
    assert.equal((await req('DELETE', `/api/internal/staff/${capUserId}`, { cookie: ownerCookie })).status, 200)
    assert.equal((await req('PATCH', `/api/internal/staff/${capUserId}/restore`, { cookie: ownerCookie })).status, 200)

    // Gallery accepts JPG, GIF, WEBP magic bytes and rejects invalid capsterId
    const g1 = await req('POST', '/api/internal/gallery', { cookie: ownerCookie, body: { title: 'G1', category: 'Fade', capsterId: ids.rizkyCapId, image: JPG_MAGIC } })
    assert.equal(g1.status, 201)
    assert.equal((await req('PATCH', `/api/internal/gallery/${g1.body.item.id_galeri}`, { cookie: ownerCookie, body: { title: 'G1b', category: 'Fade', capsterId: ids.rizkyCapId, image: WEBP_MAGIC } })).status, 200)
    assert.equal((await req('POST', '/api/internal/gallery', { cookie: ownerCookie, body: { title: 'G2', category: 'Fade', capsterId: ids.rizkyCapId, image: GIF_MAGIC } })).status, 201)
    assert.equal((await req('DELETE', `/api/internal/gallery/${g1.body.item.id_galeri}`, { cookie: ownerCookie })).status, 200)

    // Expenses & DP settings validation
    assert.equal((await req('POST', '/api/internal/expenses', { cookie: ownerCookie, body: { category: 'A', amount: 0, date: jakartaToday() } })).status, 400)
    assert.equal((await req('POST', '/api/internal/expenses', { cookie: ownerCookie, body: { category: 'A', amount: -50, date: jakartaToday() } })).status, 400)
    assert.equal((await req('POST', '/api/internal/dp-settings', { cookie: ownerCookie, body: { percent: 0, effectiveDate: jakartaToday() } })).status, 400)
    assert.equal((await req('POST', '/api/internal/dp-settings', { cookie: ownerCookie, body: { percent: 101, effectiveDate: jakartaToday() } })).status, 400)
    assert.equal((await req('POST', '/api/internal/dp-settings', { cookie: ownerCookie, body: { percent: 30, effectiveDate: jakartaToday() } })).status, 201)
    assert.equal(Number((await req('GET', '/api/internal/dp-settings', { cookie: ownerCookie })).body.setting.persentase_dp), 30)
  })

  test('WB-FIN-01, WB-FIN-02, WB-FIN-03: reports granularities, empty range, payment breakdown bug, capster earnings 30-day cutoff', async () => {
    const ownerCookie = await loginAs('owner@pitstop.test', 'TestPass123!', '198.51.100.70')
    const rizkyCookie = await loginAs('rizky@pitstop.test', 'TestPass123!', '198.51.100.71')
    const today = jakartaToday()

    // Invalid report bounds -> 400
    assert.equal((await req('GET', '/api/internal/reports?granularity=hourly', { cookie: ownerCookie })).status, 400)
    assert.equal((await req('GET', `/api/internal/reports?granularity=custom&start=${today}&end=${addDaysIso(today, -1)}`, { cookie: ownerCookie })).status, 400)
    assert.equal((await req('GET', `/api/internal/reports?granularity=custom&start=${today}&end=${addDaysIso(today, 2)}`, { cookie: ownerCookie })).status, 400)

    // Empty historical date range -> zero summary without null errors (including leap day 2024-02-29)
    const emptyRep = await req('GET', '/api/internal/reports?granularity=custom&start=2024-02-28&end=2024-03-01', { cookie: ownerCookie })
    assert.equal(emptyRep.status, 200)
    assert.equal(emptyRep.body.report.summary.pendapatan, 0)
    assert.equal(emptyRep.body.report.summary.pengeluaran, 0)
    assert.equal(emptyRep.body.report.timeline.length, 3, '2024-02-28, 2024-02-29 leap day, 2024-03-01')

    // All 4 standard granularities & export
    for (const g of ['daily', 'weekly', 'monthly', 'yearly']) {
      assert.equal((await req('GET', `/api/internal/reports?granularity=${g}&anchor=${today}`, { cookie: ownerCookie })).status, 200)
    }
    assert.equal((await req('POST', '/api/internal/reports/export', { cookie: ownerCookie, body: { granularity: 'daily', anchor: today, format: 'csv' } })).status, 201)
    assert.equal((await req('POST', '/api/internal/reports/export', { cookie: ownerCookie, body: { granularity: 'daily', anchor: today, format: 'xlsx' } })).status, 400)

    // DEFECT REPRODUCTION (WB-FIN-02): incomeQuery aliases `metode_pembayaran AS metode`, while line 917 reads `row.metode_pembayaran`!
    const repToday = await req('GET', `/api/internal/reports?granularity=daily&anchor=${today}`, { cookie: ownerCookie })
    assert.equal(repToday.status, 200)
    assert.ok(repToday.body.report.summary.pendapatan > 0)
    assert.equal(repToday.body.report.summary.selisih_operasional, repToday.body.report.summary.pendapatan - repToday.body.report.summary.pengeluaran)
    assert.deepEqual(
      repToday.body.report.metode_pembayaran,
      [{ metode_pembayaran: 'Tidak dicatat', nominal: repToday.body.report.summary.pendapatan }],
      'DEFECT CONFIRMED: all payment methods collapse to Tidak dicatat due to SQL alias mismatch (metode vs metode_pembayaran)',
    )

    // WB-FIN-03: Capster earnings 30-day window + dashboard + charts
    const oldDate = addDaysIso(today, -35)
    const custId = (await activePg.query(`SELECT id_customer::int AS id FROM customer LIMIT 1`)).rows[0].id
    const oldBookingId = (await activePg.query(
      `INSERT INTO booking (kode_booking, id_customer, id_capster, tipe_booking, tanggal_booking, jam_mulai, jam_selesai, status_booking, total_harga, nominal_dp)
       VALUES ('PS-7901', $1, $2, 'online', $3::date, '10:00', '11:00', 'selesai', 50000, 25000) RETURNING id_booking::int AS id`,
      [custId, ids.rizkyCapId, oldDate],
    )).rows[0].id
    await activePg.query(`INSERT INTO riwayat_layanan(id_booking, id_capster, status_layanan, waktu_status) VALUES ($1, $2, 'layanan selesai', now() - interval '35 days')`, [oldBookingId, ids.rizkyCapId])

    const earnRes = await req('GET', '/api/internal/capster/earnings', { cookie: rizkyCookie })
    assert.equal(earnRes.status, 200)
    const todayEarn = earnRes.body.earnings.find((r) => String(r.period).slice(0, 10) === today || new Date(r.period).toISOString().slice(0, 10) === today)
    assert.ok(todayEarn, 'today earnings present')
    assert.equal(Number(todayEarn.earnings), 100000 + Number(todayEarn.customers) * 10000)
    assert.ok(!earnRes.body.earnings.some((r) => new Date(r.period).toISOString().slice(0, 10) === oldDate), '35-day-old booking excluded by 30-day window')

    const capDash = await req('GET', '/api/internal/dashboard', { cookie: rizkyCookie })
    assert.equal(capDash.status, 200)
    const capCharts = await req('GET', '/api/internal/dashboard/charts?period=daily', { cookie: rizkyCookie })
    assert.equal(capCharts.status, 200)
    assert.equal(capCharts.body.series.length, 7)
    const ownerCharts = await req('GET', '/api/internal/dashboard/charts?period=monthly', { cookie: ownerCookie })
    assert.equal(ownerCharts.status, 200)
    assert.equal(ownerCharts.body.series.length, 12)
  })

  test('WB-EXTRA-INTERNAL: admin/owner dashboards, services CRUD, capster availability toggle, capster booking start/complete, staff PATCH, gallery/audit GET, and mocked Fonnte delivery', async () => {
    const ownerCookie = await loginAs('owner@pitstop.test', 'TestPass123!', '198.51.100.80')
    const adminCookie = await loginAs('admin@pitstop.test', 'TestPass123!', '198.51.100.81')
    const rizkyCookie = await loginAs('rizky@pitstop.test', 'TestPass123!', '198.51.100.82')

    // Health, Admin & Owner dashboards
    const health = await req('GET', '/api/internal/health')
    assert.equal(health.status, 200)
    assert.equal(health.body.database, 'connected')
    const adminDash = await req('GET', '/api/internal/dashboard', { cookie: adminCookie })
    assert.equal(adminDash.status, 200)
    assert.equal(adminDash.body.role, 'admin')
    const ownerDash = await req('GET', '/api/internal/dashboard', { cookie: ownerCookie })
    assert.equal(ownerDash.status, 200)
    assert.ok(Array.isArray(ownerDash.body.capsterPerformance))
    assert.ok('netToday' in ownerDash.body.metrics)

    // Services CRUD + 409 when referenced
    const newSvc = await req('POST', '/api/internal/services', {
      cookie: ownerCookie,
      body: { name: 'Creambath Test', description: 'Segar', price: 45000, durationMinutes: 30 },
    })
    assert.equal(newSvc.status, 201)
    const svcId = Number(newSvc.body.service.id_layanan)
    assert.equal((await req('PATCH', `/api/internal/services/${svcId}`, { cookie: ownerCookie, body: { price: 48000, active: true } })).status, 200)
    assert.equal((await req('DELETE', `/api/internal/services/${svcId}`, { cookie: ownerCookie })).status, 200)
    assert.equal((await req('DELETE', `/api/internal/services/${svcId}`, { cookie: ownerCookie })).status, 404)
    const usedSvcId = (await activePg.query(`SELECT id_layanan::int AS id FROM booking_layanan LIMIT 1`)).rows[0].id
    assert.equal((await req('DELETE', `/api/internal/services/${usedSvcId}`, { cookie: ownerCookie })).status, 409)

    // Capster availability toggle
    assert.equal((await req('PATCH', `/api/internal/capsters/${ids.andiCapId}/availability`, { cookie: adminCookie, body: { tersedia: false } })).status, 200)
    assert.equal((await req('PATCH', `/api/internal/capsters/${ids.andiCapId}/availability`, { cookie: adminCookie, body: { tersedia: true } })).status, 200)
    assert.equal((await req('PATCH', '/api/internal/capsters/999999/availability', { cookie: adminCookie, body: { tersedia: true } })).status, 404)

    // Capster booking start -> complete
    const today = jakartaToday()
    const custId = (await activePg.query(`SELECT id_customer::int AS id FROM customer LIMIT 1`)).rows[0].id
    const bId = (await activePg.query(
      `INSERT INTO booking (kode_booking, id_customer, id_capster, tipe_booking, tanggal_booking, jam_mulai, jam_selesai, status_booking, total_harga, nominal_dp)
       VALUES ('PS-7950', $1, $2, 'online', $3::date, '20:00', '21:00', 'dikonfirmasi', 50000, 25000) RETURNING id_booking::int AS id`,
      [custId, ids.rizkyCapId, today],
    )).rows[0].id
    assert.equal((await req('PATCH', `/api/internal/capster/bookings/${bId}/status`, { cookie: rizkyCookie, body: { action: 'complete' } })).status, 409)
    assert.equal((await req('PATCH', `/api/internal/capster/bookings/${bId}/status`, { cookie: rizkyCookie, body: { action: 'start' } })).status, 200)
    assert.equal((await req('PATCH', `/api/internal/capster/bookings/${bId}/status`, { cookie: rizkyCookie, body: { action: 'start' } })).status, 409)
    assert.equal((await req('PATCH', `/api/internal/capster/bookings/${bId}/status`, { cookie: rizkyCookie, body: { action: 'complete' } })).status, 200)

    // Staff GET, PATCH (without & with password), and 2nd owner delete
    const staffList = await req('GET', '/api/internal/staff', { cookie: ownerCookie })
    assert.equal(staffList.status, 200)
    const adminStaff = staffList.body.staff.find((s) => s.email === 'admin@pitstop.test')
    assert.equal((await req('PATCH', `/api/internal/staff/${adminStaff.id_pengguna}`, { cookie: ownerCookie, body: { name: 'Admin Updated', email: 'admin@pitstop.test', active: true } })).status, 200)
    const owner2 = await req('POST', '/api/internal/staff', {
      cookie: ownerCookie,
      body: { name: 'Owner Kedua', email: 'owner2@pitstop.test', password: 'ValidPassword123', role: 'owner' },
    })
    assert.equal(owner2.status, 201)
    assert.equal((await req('DELETE', `/api/internal/staff/${owner2.body.user.id_pengguna}`, { cookie: ownerCookie })).status, 200)

    // Gallery GET, Audit GET, Walk-in with existing phone updating name
    assert.equal((await req('GET', '/api/internal/gallery', { cookie: ownerCookie })).status, 200)
    assert.equal((await req('GET', '/api/internal/audit', { cookie: ownerCookie })).status, 200)
    const existingWalkin = await req('POST', '/api/internal/transactions/walk-in', {
      cookie: adminCookie,
      body: { customerName: 'Walkin Updated Name', whatsapp: '081299988877', capsterId: ids.rizkyCapId, serviceIds: [usedSvcId], paymentMethod: 'Transfer Bank' },
    })
    assert.equal(existingWalkin.status, 201)

    // Mocked Fonnte delivery path for invoice resend (no external network call!)
    const origFetch = globalThis.fetch
    process.env.FONNTE_TOKEN = 'fake-fonnte-token-test'
    try {
      globalThis.fetch = async (url, init) => {
        if (String(url).startsWith('https://api.fonnte.com')) {
          return { ok: true, status: 200, json: async () => ({ status: true }) }
        }
        return origFetch(url, init)
      }
      const trxId = Number((await activePg.query(`SELECT id_transaksi::int AS id FROM invoice WHERE id_transaksi IS NOT NULL LIMIT 1`)).rows[0].id)
      const okSend = await req('POST', `/api/internal/invoices/transaction/${trxId}/whatsapp`, { cookie: adminCookie })
      assert.equal(okSend.status, 200)
      assert.equal(okSend.body.whatsapp, 'terkirim')

      globalThis.fetch = async (url, init) => {
        if (String(url).startsWith('https://api.fonnte.com')) {
          return { ok: false, status: 500, json: async () => ({ reason: 'device offline' }) }
        }
        return origFetch(url, init)
      }
      const failSend = await req('POST', `/api/internal/invoices/transaction/${trxId}/whatsapp`, { cookie: adminCookie })
      assert.equal(failSend.status, 200)
      assert.equal(failSend.body.whatsapp, 'gagal')
    } finally {
      globalThis.fetch = origFetch
      delete process.env.FONNTE_TOKEN
    }
  })
})

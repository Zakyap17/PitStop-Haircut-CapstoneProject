import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { register } from 'node:module'
import { fileURLToPath } from 'node:url'

register('./alias-loader.mjs', import.meta.url)

const { api, ApiError } = await import('../lib/api.ts')
const { internalApi } = await import('../lib/internal-api.ts')
const { isValidPhone } = await import('../lib/phone.ts')
const { formatRupiah, formatRupiahTight, dotTime, formatDayChip, formatLongDate, toIsoDate, fromIsoDate, addMinutesToTime } = await import('../lib/format.ts')
const {
  buildBookableDays,
  isReservationCancelled,
  isAwaitingDp,
  isReservationActive,
  isReservationPast,
  slotLengthMinutes,
  slotsNeeded,
  slotsCovered,
} = await import('../lib/booking-rules.ts')

const FRONTEND_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function withMockFetch(handler, fn) {
  const original = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url, init })
    return handler(url, init)
  }
  return Promise.resolve()
    .then(() => fn(calls))
    .finally(() => {
      globalThis.fetch = original
    })
}

describe('WB-FE-01: customer booking rules, phone parity, format helpers, and reservation payload contract', () => {
  test('phone validator matches Indonesian mobile format rules', () => {
    for (const valid of ['081234567890', '+62 812-3456-7890', '6281234567890', '81234567890']) {
      assert.equal(isValidPhone(valid), true, valid)
    }
    for (const invalid of ['', '0215551234', '0712345678', '08123', 'abc']) {
      assert.equal(isValidPhone(invalid), false, invalid)
    }
  })

  test('booking-rules handles empty/single/multi slot intervals, rounding, and reservation states', () => {
    assert.equal(slotLengthMinutes([]), 60)
    assert.equal(slotLengthMinutes(['10:00']), 60)
    assert.equal(slotLengthMinutes(['10:00', '11:30', '13:00']), 90)
    assert.equal(slotsNeeded(45, ['10:00', '11:00']), 1)
    assert.equal(slotsNeeded(90, ['10:00', '11:00']), 2)
    assert.deepEqual(slotsCovered('10:00', 2, ['10:00', '11:00', '12:00']), ['10:00', '11:00'])
    assert.equal(buildBookableDays(7).length, 7)

    const future = { date: '2099-12-31', time: '14:00', status: 'menunggu_pembayaran' }
    const past = { date: '2020-01-01', time: '10:00', status: 'dikonfirmasi' }
    const cancelled = { date: '2099-12-31', time: '14:00', status: 'dibatalkan' }
    assert.equal(isAwaitingDp(future), true)
    assert.equal(isReservationActive(future), true)
    assert.equal(isReservationCancelled(cancelled), true)
    assert.equal(isReservationActive(cancelled), false)
    assert.equal(isReservationPast(future), false)
    assert.equal(isReservationPast(past), true)
  })

  test('format helpers output deterministic Indonesian currency and time strings', () => {
    assert.equal(formatRupiah(50000), 'Rp\u00A050.000')
    assert.equal(formatRupiahTight(50000), 'Rp50.000')
    assert.equal(dotTime('14:30'), '14.30')
    assert.equal(addMinutesToTime('14:00', 90), '15:30')
    const parsed = fromIsoDate('2026-11-25')
    assert.equal(toIsoDate(parsed), '2026-11-25')
    assert.match(formatDayChip(parsed), /25$/)
    assert.match(formatLongDate(parsed), /2026/)
  })

  test('createReservation sends single serviceId contract and maps backend rejection to ApiError', async () => {
    await withMockFetch(
      async () => ({
        ok: false,
        status: 409,
        json: async () => ({ error: { code: 'slot_taken', message: 'Slot sudah diambil.' } }),
      }),
      async (calls) => {
        await assert.rejects(
          api.createReservation({
            serviceId: 'haircut-dewasa',
            barberId: 'rizky',
            date: '2026-11-26',
            time: '14:00',
            customerName: 'Budi',
            customerPhone: '081234567890',
          }),
          (err) => err instanceof ApiError && err.status === 409 && err.code === 'slot_taken',
        )
        assert.equal(calls[0].init.method, 'POST')
        const sent = JSON.parse(calls[0].init.body)
        assert.equal(sent.serviceId, 'haircut-dewasa')
        assert.equal('serviceIds' in sent, false)
      },
    )
  })
})

describe('WB-FE-02, WB-FE-03, WB-FE-04: public API client availability, lookup/reschedule/cancel, OTP/payment', () => {
  test('WB-FE-02: getAvailability maps network failure and malformed JSON safely', async () => {
    await withMockFetch(
      async () => {
        throw new Error('ECONNREFUSED')
      },
      async () => {
        await assert.rejects(api.getAvailability('2026-11-26', 'haircut-dewasa'), (err) => err instanceof ApiError && err.status === 0 && err.code === 'network')
      },
    )

    await withMockFetch(
      async () => ({
        ok: false,
        status: 502,
        json: async () => {
          throw new Error('not json')
        },
      }),
      async () => {
        await assert.rejects(api.getAvailability('2026-11-26', 'haircut-dewasa'), (err) => err instanceof ApiError && err.status === 502 && err.code === 'server_error')
      },
    )
  })

  test('WB-FE-03: lookup/reschedule/cancel keep phone in POST body and out of URL query', async () => {
    await withMockFetch(
      async () => ({
        ok: true,
        status: 200,
        json: async () => ({ reservation: { code: 'PS-1234', status: 'dibatalkan' } }),
      }),
      async (calls) => {
        await api.lookupReservation('PS-1234', '081234567890')
        await api.rescheduleReservation('PS-1234', { phone: '081234567890', barberId: 'rizky', date: '2026-11-27', time: '10:00' })
        await api.cancelReservation('PS-1234', '081234567890')
        assert.equal(calls.length, 3)
        for (const call of calls) {
          assert.equal(call.init.method, 'POST')
          assert.ok(!call.url.includes('081234567890'), 'phone must never appear in URL')
          assert.equal(call.init.cache, 'no-store')
        }
      },
    )
  })

  test('WB-FE-04: OTP, history, and payment client methods honor server status contracts', async () => {
    await withMockFetch(
      async (url) => {
        if (url === '/api/payments/config') return { ok: true, status: 200, json: async () => ({ online: false, provider: null, sandbox: null }) }
        if (url === '/api/reservations/PS-1234/pay/sync') return { ok: true, status: 200, json: async () => ({ result: 'ignored', reservation: { code: 'PS-1234', status: 'menunggu_pembayaran' } }) }
        return { ok: true, status: 200, json: async () => ({ to: '0812••••890', expiresInSeconds: 300, resendAfterSeconds: 60 }) }
      },
      async () => {
        const cfg = await api.getPaymentConfig()
        assert.equal(cfg.online, false)
        const sync = await api.syncPayment('PS-1234', '081234567890')
        assert.equal(sync.result, 'ignored')
        assert.equal(sync.reservation.status, 'menunggu_pembayaran')
        const otp = await api.requestOtp({ phone: '081234567890', customerName: 'Budi' })
        assert.equal(otp.expiresInSeconds, 300)
        await api.getHistory('081234567890', '123456')
        await api.getTryOnStatus()
        await api.analyzeFace({ mimeType: 'image/png', base64: 'AA==' })
        await api.generateTryOn({ photo: { mimeType: 'image/png', base64: 'AA==' }, reference: { mimeType: 'image/png', base64: 'AA==' }, haircutName: 'Skin Fade' })
        await api.startPayment('PS-1234', '081234567890')
      },
    )
  })
})

describe('WB-FE-05 & WB-FE-06: internal API client and role-aware layout configuration', () => {
  test('WB-FE-06: internalApi includes credentials, no-store, JSON fallback, and error mapping', async () => {
    await withMockFetch(
      async () => ({ ok: true, status: 200, json: async () => ({ user: { id: 1, role: 'owner' } }) }),
      async (calls) => {
        const data = await internalApi('/api/internal/auth/me')
        assert.equal(data.user.role, 'owner')
        assert.equal(calls[0].init.credentials, 'include')
        assert.equal(calls[0].init.cache, 'no-store')
        assert.equal(calls[0].init.headers.get('Content-Type'), 'application/json')
      },
    )

    await withMockFetch(
      async () => ({ ok: false, status: 403, json: async () => ({ error: 'Akses ditolak.' }) }),
      async () => {
        await assert.rejects(internalApi('/api/internal/reports'), (err) => err instanceof Error && err.message === 'Akses ditolak.')
      },
    )

    await withMockFetch(
      async () => ({ ok: false, status: 500, json: async () => { throw new Error('HTML error page') } }),
      async () => {
        await assert.rejects(internalApi('/api/internal/reports'), (err) => err instanceof Error && err.message === 'Permintaan gagal (500).')
      },
    )
  })

  test('WB-FE-05: internal layouts enforce role allowlists matching backend RBAC groups', () => {
    const adminLayout = fs.readFileSync(path.join(FRONTEND_ROOT, 'app', 'admin', 'layout.tsx'), 'utf8')
    const ownerLayout = fs.readFileSync(path.join(FRONTEND_ROOT, 'app', 'owner', 'layout.tsx'), 'utf8')
    const capsterLayout = fs.readFileSync(path.join(FRONTEND_ROOT, 'app', 'capster', 'layout.tsx'), 'utf8')
    assert.match(adminLayout, /allowed=\{\['admin', 'owner'\]\}/)
    assert.match(ownerLayout, /allowed=\{\['owner'\]\}/)
    assert.match(capsterLayout, /allowed=\{\['capster'\]\}/)
  })
})

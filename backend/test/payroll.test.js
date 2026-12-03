const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const { capsterPay, jakartaClock, startPayrollScheduler, startPayrollFromEnv } = require('../src/internal/payroll')

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

describe('gaji harian otomatis', () => {
  it('capster: Rp100.000 + Rp10.000 per kepala, tanpa pelanggan Rp0', () => {
    assert.equal(capsterPay(0), 0)
    assert.equal(capsterPay(1), 110_000)
    assert.equal(capsterPay(7), 170_000)
  })

  it('membaca tanggal dan jam di zona Jakarta, termasuk saat tanggal UTC berbeda', () => {
    assert.deepEqual(jakartaClock(new Date('2026-12-03T15:00:00Z')), { date: '2026-12-03', minutes: 22 * 60 })
    // 17:30 UTC = 00:30 WIB keesokan harinya
    assert.deepEqual(jakartaClock(new Date('2026-12-03T17:30:00Z')), { date: '2026-12-04', minutes: 30 })
    assert.deepEqual(jakartaClock(new Date('2026-12-03T14:59:00Z')), { date: '2026-12-03', minutes: 21 * 60 + 59 })
  })

  it('belum mencatat sebelum pukul 22.00 WIB', async () => {
    const calls = []
    const stop = startPayrollScheduler({ pool: {}, intervalMs: 5, clock: () => new Date('2026-12-03T14:59:00Z'), record: async (_, date) => calls.push(date), log: () => {} })
    await wait(40)
    stop()
    assert.deepEqual(calls, [])
  })

  it('mencatat tepat sekali untuk hari itu sejak pukul 22.00 WIB', async () => {
    const calls = []
    const stop = startPayrollScheduler({ pool: {}, intervalMs: 5, clock: () => new Date('2026-12-03T15:00:00Z'), record: async (_, date) => (calls.push(date), 4), log: () => {} })
    await wait(60)
    stop()
    assert.deepEqual(calls, ['2026-12-03'])
  })

  it('server yang baru menyala lewat pukul 22.00 tetap mencatat hari itu, lalu hari berikutnya pada malamnya', async () => {
    const calls = []
    let now = new Date('2026-12-03T16:40:00Z') // 23:40 WIB
    const stop = startPayrollScheduler({ pool: {}, intervalMs: 5, clock: () => now, record: async (_, date) => (calls.push(date), 1), log: () => {} })
    await wait(30)
    now = new Date('2026-12-04T03:00:00Z') // 10:00 WIB hari berikutnya: belum waktunya
    await wait(30)
    now = new Date('2026-12-04T15:10:00Z') // 22:10 WIB hari berikutnya
    await wait(30)
    stop()
    assert.deepEqual(calls, ['2026-12-03', '2026-12-04'])
  })

  it('gagal mencatat tidak menandai selesai: dicoba lagi sampai berhasil', async () => {
    let attempts = 0
    const silence = console.error
    console.error = () => {}
    const stop = startPayrollScheduler({
      pool: {},
      intervalMs: 5,
      clock: () => new Date('2026-12-03T15:30:00Z'),
      record: async () => {
        attempts += 1
        if (attempts < 3) throw new Error('database sibuk')
        return 2
      },
      log: () => {},
    })
    await wait(120)
    stop()
    console.error = silence
    assert.equal(attempts, 3, 'berhenti mencoba setelah berhasil')
  })

  it('satu putaran tidak tumpang tindih dengan putaran berikutnya', async () => {
    let running = 0
    let peak = 0
    const stop = startPayrollScheduler({
      pool: {},
      intervalMs: 3,
      clock: () => new Date('2026-12-03T15:30:00Z'),
      record: async () => {
        running += 1
        peak = Math.max(peak, running)
        await wait(40)
        running -= 1
        return 0
      },
      log: () => {},
    })
    await wait(100)
    stop()
    assert.equal(peak, 1)
  })

  it('PAYROLL_AUTO=false atau tanpa database tidak menyalakan apa pun', () => {
    const silence = console.log
    console.log = () => {}
    try {
      assert.equal(typeof startPayrollFromEnv(null, {}), 'function')
      const stop = startPayrollFromEnv({}, { PAYROLL_AUTO: 'false' })
      assert.equal(typeof stop, 'function')
      stop()
    } finally {
      console.log = silence
    }
  })
})

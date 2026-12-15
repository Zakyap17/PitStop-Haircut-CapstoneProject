const express = require('express')
const rateLimit = require('express-rate-limit')
const { z } = require('zod')
const { badRequest } = require('../lib/errors')
const { getAvailability } = require('../services/availability')
const { loadSettings } = require('../services/settings')
const { cancelBooking, createBooking, lookupBooking, rescheduleBooking } = require('../services/bookings')

const text = (max) => z.string().trim().min(1).max(max)
const phone = z.string().trim().min(8).max(30)
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)

const schemas = {
  availability: z.object({ date: isoDate, serviceId: text(60), branchId: z.coerce.number().int().positive().optional() }),
  create: z.object({
    serviceId: text(60),
    // Kosong atau "any" = tanpa preferensi capster.
    barberId: z.string().trim().max(60).optional(),
    // Cabang yang dipilih customer. Kosong = tidak dibatasi (capster dari cabang mana pun).
    branchId: z.number().int().positive().optional(),
    date: isoDate,
    time: hhmm,
    customerName: z.string().trim().min(2).max(100),
    customerPhone: phone,
    hairstyle: z.string().trim().max(80).optional(),
    // Kode OTP 6 digit dari WhatsApp; wajib kalau OTP aktif (diperiksa di createBooking).
    otpCode: z.string().trim().regex(/^\d{6}$/).optional(),
  }),
  lookup: z.object({ code: text(20), phone }),
  reschedule: z.object({ phone, barberId: text(60), date: isoDate, time: hhmm }),
  cancel: z.object({ phone }),
}

/** Mengubah hasil validasi zod yang gagal menjadi pesan 400 yang ramah (dalam bahasa Indonesia). */
function parse(schema, data) {
  const result = schema.safeParse(data)
  if (result.success) return result.data
  const fields = [...new Set(result.error.issues.map((issue) => issue.path.join('.')).filter(Boolean))]
  throw badRequest('invalid_input', fields.length ? `Data tidak valid: ${fields.join(', ')}.` : 'Data tidak valid.')
}

function limiter(windowMs, limit, message) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: (req, res) => res.status(429).json({ error: { code: 'rate_limited', message } }),
  })
}

function reservationsRouter(ctx) {
  const router = express.Router()
  const tooMany = 'Terlalu banyak percobaan. Tunggu beberapa menit lalu coba lagi.'
  const limits = { write: 30, access: 100, ...ctx.limits }
  const writeLimit = limiter(60_000, limits.write, tooMany)
  const accessLimit = limiter(15 * 60_000, limits.access, tooMany)

  router.get('/availability', async (req, res) => {
    const query = parse(schemas.availability, req.query)
    const settings = await loadSettings(ctx.db)
    res.json(await getAvailability({ db: ctx.db, settings, clock: ctx.clock }, query))
  })

  router.post('/reservations', writeLimit, async (req, res) => {
    const reservation = await createBooking(ctx, parse(schemas.create, req.body))
    res.status(201).json({ reservation })
  })

  // POST, bukan GET, supaya email tidak tercatat di URL dan log server.
  router.post('/reservations/lookup', accessLimit, async (req, res) => {
    res.json({ reservation: await lookupBooking(ctx, parse(schemas.lookup, req.body)) })
  })

  router.post('/reservations/:code/reschedule', accessLimit, async (req, res) => {
    const body = parse(schemas.reschedule, req.body)
    res.json({ reservation: await rescheduleBooking(ctx, { code: req.params.code, ...body }) })
  })

  router.post('/reservations/:code/cancel', accessLimit, async (req, res) => {
    const body = parse(schemas.cancel, req.body)
    res.json({ reservation: await cancelBooking(ctx, { code: req.params.code, phone: body.phone }) })
  })

  return router
}

module.exports = { reservationsRouter }

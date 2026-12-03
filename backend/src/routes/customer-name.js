const express = require('express')
const rateLimit = require('express-rate-limit')
const { z } = require('zod')
const { badRequest } = require('../lib/errors')
const { normalizePhone } = require('../lib/phone')

const schema = z.object({ phone: z.string().trim().min(8).max(30) })

/**
 * Mengisi nama otomatis di form booking untuk nomor WhatsApp yang pernah bertransaksi (booking online yang tidak dibatalkan atau walk-in).
 * Hanya mengembalikan nama, tidak ada data lain. Karena menjawab "nomor ini milik siapa", batasnya dibuat ketat per alamat IP
 * supaya tidak bisa dipakai menebak banyak nomor. Nomor yang belum pernah bertransaksi dijawab sama dengan nomor yang tidak dikenal.
 */
function customerNameRouter(ctx) {
  const router = express.Router()
  const limit = rateLimit({
    windowMs: 10 * 60_000,
    limit: ctx.limits?.nameLookup ?? 15,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: (req, res) => res.status(429).json({ error: { code: 'rate_limited', message: 'Terlalu banyak percobaan. Isi nama secara manual.' } }),
  })

  // POST, bukan GET, supaya nomor tidak tercatat di URL dan log server.
  router.post('/customer-name', limit, async (req, res) => {
    const parsed = schema.safeParse(req.body)
    if (!parsed.success) throw badRequest('invalid_input', 'Isi nomor WhatsApp dengan benar.')
    res.set('Cache-Control', 'no-store')
    const phone = normalizePhone(parsed.data.phone)
    if (!phone) return res.json({ name: null })
    // Tabel transaksi (walk-in) dibuat oleh migrasi web internal, jadi belum tentu ada (mis. database tes). Tanpa itu hanya booking online yang dihitung.
    const { rows: tables } = await ctx.db.query("SELECT to_regclass('public.transaksi') IS NOT NULL AS ok")
    const walkIn = tables[0]?.ok ? "OR EXISTS (SELECT 1 FROM transaksi t WHERE t.id_customer = cu.id_customer AND t.id_booking IS NULL)" : ''
    const { rows } = await ctx.db.query(
      `SELECT cu.nama_customer AS name FROM customer cu
        WHERE cu.no_whatsapp = $1
          AND (EXISTS (SELECT 1 FROM booking b WHERE b.id_customer = cu.id_customer AND b.status_booking <> 'dibatalkan') ${walkIn})
        LIMIT 1`,
      [phone],
    )
    res.json({ name: rows[0]?.name ?? null })
  })

  return router
}

module.exports = { customerNameRouter }

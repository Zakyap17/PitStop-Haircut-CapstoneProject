/**
 * Lonceng notifikasi di web internal (admin dan owner). Isinya ditulis oleh src/notifications/admin.js saat ada kejadian pada
 * booking. Admin hanya melihat notifikasi cabangnya; owner melihat semua cabang atau cabang yang dipilih di filter.
 * Status "sudah dibaca" disimpan per pengguna.
 */
const WINDOW = `n.dibuat_at > now() - interval '7 days'`

function registerNotificationRoutes({ app, pool, requireDb, adminOwner, asyncRoute, fail, branchScope }) {
  // Tabel belum dimigrasi (backend baru jalan sebelum `npm run migrate`): lonceng kosong, bukan galat 500 tiap 30 detik.
  const missingTable = (error) => error?.code === '42P01'

  app.get('/api/internal/notifications', requireDb, adminOwner, asyncRoute(async (req, res) => {
    const branch = branchScope(req)
    try {
      const list = await pool.query(
        `SELECT n.id_notifikasi_admin AS id, n.jenis, n.judul, n.isi, n.id_booking, b.kode_booking AS kode, c.nama_cabang, n.dibuat_at, (r.id_pengguna IS NOT NULL) AS dibaca
           FROM notifikasi_admin n
           LEFT JOIN booking b ON b.id_booking = n.id_booking
           LEFT JOIN cabang c ON c.id_cabang = n.id_cabang
           LEFT JOIN notifikasi_admin_baca r ON r.id_notifikasi_admin = n.id_notifikasi_admin AND r.id_pengguna = $2
          WHERE ${WINDOW} AND ($1::bigint IS NULL OR n.id_cabang = $1::bigint)
          ORDER BY n.id_notifikasi_admin DESC LIMIT 40`,
        [branch, req.user.id],
      )
      const unread = await pool.query(
        `SELECT count(*)::int AS n FROM notifikasi_admin n
          WHERE ${WINDOW} AND ($1::bigint IS NULL OR n.id_cabang = $1::bigint)
            AND NOT EXISTS (SELECT 1 FROM notifikasi_admin_baca r WHERE r.id_notifikasi_admin = n.id_notifikasi_admin AND r.id_pengguna = $2)`,
        [branch, req.user.id],
      )
      res.json({ notifications: list.rows, unread: unread.rows[0].n })
    } catch (error) {
      if (missingTable(error)) return res.json({ notifications: [], unread: 0 })
      throw error
    }
  }))

  // Body { ids: [1,2] } menandai notifikasi tertentu, { all: true } menandai semuanya (dalam cabang yang terlihat).
  app.post('/api/internal/notifications/read', requireDb, adminOwner, asyncRoute(async (req, res) => {
    const branch = branchScope(req)
    const all = req.body?.all === true
    const ids = Array.isArray(req.body?.ids) ? [...new Set(req.body.ids.map(Number))] : []
    if (!all && (ids.length === 0 || ids.length > 100 || ids.some((id) => !Number.isSafeInteger(id) || id < 1))) {
      return fail(res, 400, 'Pilih notifikasi yang akan ditandai dibaca.')
    }
    try {
      await pool.query(
        `INSERT INTO notifikasi_admin_baca (id_notifikasi_admin, id_pengguna)
         SELECT n.id_notifikasi_admin, $2 FROM notifikasi_admin n
          WHERE ${WINDOW} AND ($1::bigint IS NULL OR n.id_cabang = $1::bigint) AND ($3::bigint[] IS NULL OR n.id_notifikasi_admin = ANY($3::bigint[]))
         ON CONFLICT DO NOTHING`,
        [branch, req.user.id, all ? null : ids],
      )
      const unread = await pool.query(
        `SELECT count(*)::int AS n FROM notifikasi_admin n
          WHERE ${WINDOW} AND ($1::bigint IS NULL OR n.id_cabang = $1::bigint)
            AND NOT EXISTS (SELECT 1 FROM notifikasi_admin_baca r WHERE r.id_notifikasi_admin = n.id_notifikasi_admin AND r.id_pengguna = $2)`,
        [branch, req.user.id],
      )
      res.json({ ok: true, unread: unread.rows[0].n })
    } catch (error) {
      if (missingTable(error)) return res.json({ ok: true, unread: 0 })
      throw error
    }
  }))
}

module.exports = { registerNotificationRoutes }

const { capsterAvailable, capsterKey, capsterOffDays, serviceKey } = require('../db/keys')
const { badRequest, conflict, notFound } = require('../lib/errors')
const { cached } = require('../lib/ttl-cache')
const { addDays, isValidIsoDate, nowInZone, toMinutes, toTime, weekdayOf } = require('../lib/time')
const { ACTIVE_STATUSES } = require('./booking-queries')

/** Aturan hari yang boleh dipesan. Satu sumber kebenaran, dipakai juga saat membuat dan mengubah booking. */
function assertBookableDate(date, settings, clock) {
  if (!isValidIsoDate(date)) throw badRequest('invalid_date', 'Tanggal tidak valid.')
  const today = nowInZone(settings.timezone, clock()).date
  const last = addDays(today, settings.bookingDaysAhead - 1)
  if (date < today || date > last) {
    throw badRequest('date_out_of_range', `Booking hanya bisa untuk ${settings.bookingDaysAhead} hari ke depan, mulai hari ini.`)
  }
}

/** Jam mulai yang bisa dipesan, berurutan. */
async function loadSlotTimes(db) {
  const { rows } = await cached(db, 'slot-times', 20_000, () => db.query('SELECT time FROM booking_slots WHERE is_active ORDER BY time'))
  return rows.map((row) => row.time)
}

/** Panjang satu slot (menit): selisih terkecil antar jam mulai berurutan, mis. slot per jam = 60. */
function slotLengthMinutes(slotTimes) {
  const starts = slotTimes.map(toMinutes).sort((a, b) => a - b)
  let smallest = Infinity
  for (let i = 1; i < starts.length; i += 1) if (starts[i] > starts[i - 1]) smallest = Math.min(smallest, starts[i] - starts[i - 1])
  return Number.isFinite(smallest) ? smallest : 60
}

/**
 * Waktu yang ditahan untuk satu layanan: durasinya dibulatkan ke atas ke kelipatan satu slot.
 * Contoh slot per jam: potong 45 menit menahan 1 slot (60 menit), hair coloring 90 menit menahan 2 slot (120 menit).
 */
function reserveMinutes(duration, slotLength) {
  return Math.max(1, Math.ceil(duration / slotLength)) * slotLength
}

/** Waktu yang ditahan (menit) untuk layanan berdurasi `duration`, memakai jam slot yang berlaku sekarang. */
async function loadReservedMinutes(db, duration) {
  return reserveMinutes(duration, slotLengthMinutes(await loadSlotTimes(db)))
}

/** Layanan aktif berdasarkan kunci (id di web). */
async function loadService(db, key) {
  const { rows } = await db.query(
    `SELECT * FROM (
       SELECT l.id_layanan::int AS id, ${serviceKey('l')} AS slug, l.nama_layanan AS name, round(l.harga)::int AS price, l.durasi_menit AS duration
         FROM layanan l WHERE l.status_aktif
     ) service WHERE slug = $1`,
    [key],
  )
  if (rows.length === 0) throw notFound('Layanan tidak ditemukan.')
  return rows[0]
}

/** Cabang aktif yang boleh dipilih customer. Cabang nonaktif tidak tampil dan tidak bisa menerima booking baru. */
async function loadBranches(db) {
  const { rows } = await db.query(
    `SELECT id_cabang::int AS id, nama_cabang AS name, alamat AS address, no_kontak AS phone FROM cabang WHERE status_aktif ORDER BY id_cabang`,
  )
  return rows
}

/** Memastikan cabang yang dipilih ada dan aktif. Kosong = tidak membatasi cabang. */
async function assertBranch(db, branchId) {
  if (branchId === undefined || branchId === null || branchId === '') return null
  const id = Number(branchId)
  const { rows } = Number.isSafeInteger(id) ? await db.query('SELECT id_cabang::int AS id, status_aktif FROM cabang WHERE id_cabang = $1', [id]) : { rows: [] }
  if (rows.length === 0) throw notFound('Cabang tidak ditemukan.')
  if (!rows[0].status_aktif) throw conflict('branch_inactive', 'Cabang ini sedang tidak menerima booking. Pilih cabang lain.')
  return id
}

/**
 * Capster aktif dan tersedia (saklar admin menyala), berurutan menurut id. Yang sedang tidak tersedia tidak ikut dipilihkan.
 * branchId mengisi hanya capster di cabang itu; tanpa branchId semua cabang.
 */
async function loadCapsters(db, branchId = null) {
  const { rows } = await db.query(
    `SELECT c.id_capster::int AS id, ${capsterKey('c')} AS slug, c.nama_capster AS name, ${capsterOffDays('c')} AS off_days, c.id_cabang::int AS branch_id,
              (SELECT nama_cabang FROM cabang WHERE id_cabang = c.id_cabang) AS branch_name
       FROM capster c WHERE c.status_aktif AND ${capsterAvailable('c')} AND ($1::bigint IS NULL OR c.id_cabang = $1::bigint) ORDER BY c.id_capster`,
    [branchId],
  )
  return rows
}

async function loadCapsterBySlug(db, key) {
  const { rows } = await db.query(
    `SELECT * FROM (
       SELECT c.id_capster::int AS id, ${capsterKey('c')} AS slug, c.nama_capster AS name, ${capsterOffDays('c')} AS off_days,
              c.id_cabang::int AS branch_id, (SELECT nama_cabang FROM cabang WHERE id_cabang = c.id_cabang) AS branch_name, ${capsterAvailable('c')} AS available
         FROM capster c WHERE c.status_aktif
     ) capster WHERE slug = $1`,
    [key],
  )
  if (rows.length === 0) throw notFound('Kapster tidak ditemukan.')
  if (!rows[0].available) throw conflict('barber_unavailable', `Kapster ${rows[0].name} sedang tidak tersedia. Pilih kapster lain.`)
  return rows[0]
}

/** Jadwal kerja capster pada satu tanggal (tabel jadwal_capster): { capsterId: [{ start, end, status }] }. */
async function loadSchedules(db, date) {
  const { rows } = await db.query(
    `SELECT id_capster::int AS capster_id, to_char(jam_mulai, 'HH24:MI') AS s, to_char(jam_selesai, 'HH24:MI') AS e, status_slot AS status
       FROM jadwal_capster WHERE tanggal = $1::date`,
    [date],
  )
  const byCapster = {}
  for (const row of rows) (byCapster[row.capster_id] ??= []).push({ start: toMinutes(row.s), end: toMinutes(row.e), status: row.status })
  return byCapster
}

/**
 * Booking yang menahan slot pada satu tanggal. Booking yang masih menunggu DP hanya menahan slot selama
 * dp_hold_minutes; lewat itu slotnya dianggap kosong (dan booking-nya dibatalkan oleh worker).
 */
async function loadBusyIntervals(db, date, { settings, clock, excludeCode = null }) {
  const { rows } = await db.query(
    `SELECT id_capster::int AS capster_id, to_char(jam_mulai, 'HH24:MI') AS s, to_char(jam_selesai, 'HH24:MI') AS e
       FROM booking
      WHERE tanggal_booking = $1::date
        AND status_booking = ANY($2::text[])
        AND (status_booking <> 'menunggu_pembayaran' OR created_at > $3::timestamptz - make_interval(mins => $4))
        AND ($5::text IS NULL OR kode_booking <> $5)`,
    [date, ACTIVE_STATUSES, clock().toISOString(), settings.dpHoldMinutes, excludeCode],
  )
  return rows.map((row) => ({ capsterId: row.capster_id, start: toMinutes(row.s), end: toMinutes(row.e) }))
}

/**
 * Jadwal kerja capster dan booking yang menahan slot pada satu tanggal, dalam SATU query (UNION ALL). Dipakai di dalam transaksi booking,
 * tempat dua query terpisah berarti dua kali bolak-balik ke database. Hasilnya sama dengan loadSchedules ditambah loadBusyIntervals.
 */
async function loadDayState(db, date, { settings, clock, excludeCode = null }) {
  const { rows } = await db.query(
    `SELECT 'jadwal' AS kind, id_capster::int AS capster_id, to_char(jam_mulai, 'HH24:MI') AS s, to_char(jam_selesai, 'HH24:MI') AS e, status_slot::text AS status
       FROM jadwal_capster WHERE tanggal = $1::date
     UNION ALL
     SELECT 'booking', id_capster::int, to_char(jam_mulai, 'HH24:MI'), to_char(jam_selesai, 'HH24:MI'), NULL::text
       FROM booking
      WHERE tanggal_booking = $1::date
        AND status_booking = ANY($2::text[])
        AND (status_booking <> 'menunggu_pembayaran' OR created_at > $3::timestamptz - make_interval(mins => $4))
        AND ($5::text IS NULL OR kode_booking <> $5)`,
    [date, ACTIVE_STATUSES, clock().toISOString(), settings.dpHoldMinutes, excludeCode],
  )
  const schedules = {}
  const busy = []
  for (const row of rows) {
    if (row.kind === 'jadwal') (schedules[row.capster_id] ??= []).push({ start: toMinutes(row.s), end: toMinutes(row.e), status: row.status })
    else busy.push({ capsterId: row.capster_id, start: toMinutes(row.s), end: toMinutes(row.e) })
  }
  return { schedules, busy }
}

/** Apakah layanan berdurasi `duration` yang mulai pukul `startMinutes` muat di jam toko, tidak menabrak istirahat, dan belum lewat. */
function fitsShopHours({ startMinutes, duration, date, settings, clock }) {
  const endMinutes = startMinutes + duration
  if (startMinutes < toMinutes(settings.opensAt) || endMinutes > toMinutes(settings.closesAt)) return false

  if (settings.breakFrom && settings.breakTo) {
    const breakFrom = toMinutes(settings.breakFrom)
    const breakTo = toMinutes(settings.breakTo)
    if (startMinutes < breakTo && endMinutes > breakFrom) return false
  }

  const now = nowInZone(settings.timezone, clock())
  if (date === now.date && startMinutes <= now.minutes + settings.minLeadMinutes) return false
  return true
}

/**
 * Apakah capster ini bisa melayani jam itu.
 * Jam kerja: kalau capster punya baris di jadwal_capster untuk tanggal itu, hanya jam berstatus "tersedia" yang berlaku
 * ("libur" atau tidak ada yang cocok = tidak bisa). Kalau tidak punya baris, ikut jam buka toko dan hari libur mingguan bawaannya.
 */
function isCapsterFree({ capster, date, startMinutes, duration, busy, schedules }) {
  const endMinutes = startMinutes + duration
  const windows = schedules[capster.id] ?? []
  const working =
    windows.length > 0
      ? windows.some((window) => window.status === 'tersedia' && startMinutes >= window.start && endMinutes <= window.end)
      : !capster.off_days.includes(weekdayOf(date))
  if (!working) return false
  return !busy.some((item) => item.capsterId === capster.id && startMinutes < item.end && endMinutes > item.start)
}

/**
 * Ketersediaan satu hari untuk satu layanan: untuk tiap jam, daftar capster (slug) yang bisa melayani.
 * Jam tanpa capster tetap dikirim (barbers kosong) supaya tampilan bisa menandainya penuh.
 */
async function getAvailability({ db, settings, clock }, { date, serviceId, branchId }) {
  assertBookableDate(date, settings, clock)
  const service = await loadService(db, serviceId)
  const branch = await assertBranch(db, branchId)
  const [slotTimes, capsters, schedules, busy] = await Promise.all([
    loadSlotTimes(db),
    loadCapsters(db, branch),
    loadSchedules(db, date),
    loadBusyIntervals(db, date, { settings, clock }),
  ])

  // Slot yang ditahan = durasi dibulatkan ke atas ke kelipatan satu slot (hair coloring 90 menit menahan 2 slot per jam).
  const slotLength = slotLengthMinutes(slotTimes)
  const reservedMinutes = reserveMinutes(service.duration, slotLength)
  const slots = slotTimes.map((time) => {
    const startMinutes = toMinutes(time)
    const open = fitsShopHours({ startMinutes, duration: reservedMinutes, date, settings, clock })
    const barbers = open
      ? capsters.filter((capster) => isCapsterFree({ capster, date, startMinutes, duration: reservedMinutes, busy, schedules })).map((capster) => capster.slug)
      : []
    return { time: toTime(startMinutes), barbers }
  })

  return { date, serviceId: service.slug, durationMinutes: service.duration, reservedMinutes, slotsNeeded: reservedMinutes / slotLength, slots }
}

module.exports = {
  assertBookableDate,
  loadSlotTimes,
  loadDayState,
  reserveMinutes,
  slotLengthMinutes,
  loadReservedMinutes,
  loadService,
  loadBranches,
  assertBranch,
  loadCapsters,
  loadCapsterBySlug,
  loadSchedules,
  loadBusyIntervals,
  fitsShopHours,
  isCapsterFree,
  getAvailability,
}

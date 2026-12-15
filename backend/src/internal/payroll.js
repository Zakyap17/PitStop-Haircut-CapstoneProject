/**
 * Pencatatan gaji harian otomatis. Setiap hari pukul 22.00 WIB, pengeluaran kategori "Gaji Karyawan" dibuat per karyawan:
 *   - capster : Rp100.000 + Rp10.000 per kepala yang selesai dicukur hari itu. Tidak ada pelanggan yang selesai = Rp0
 *               (aturan yang sama dengan pendapatan capster di dashboard, jadi angkanya selalu cocok).
 *   - admin   : Rp100.000 per hari, hanya pada hari yang ada aktivitas (ada booking atau transaksi), supaya hari toko tutup
 *               tidak menghasilkan pengeluaran palsu. Tidak ada data absensi, jadi aktivitas dipakai sebagai penanda hari buka.
 * Owner tidak digaji lewat sini. Aman dijalankan berulang: satu karyawan hanya punya satu catatan gaji per tanggal.
 */
const CATEGORY = 'Gaji Karyawan'
const CAPSTER_BASE = 100_000
const CAPSTER_PER_HEAD = 10_000
const ADMIN_DAILY = 100_000
const ZONE = 'Asia/Jakarta'

/** Gaji capster sehari dari jumlah kepala yang selesai dicukur. */
function capsterPay(heads) {
  return heads > 0 ? CAPSTER_BASE + heads * CAPSTER_PER_HEAD : 0
}

const rupiah = (value) => `Rp${Number(value).toLocaleString('id-ID')}`

/** Tanggal (YYYY-MM-DD) dan jam:menit di Jakarta untuk sebuah waktu. */
function jakartaClock(now = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', { timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(now)
      .map((part) => [part.type, part.value]),
  )
  return { date: `${parts.year}-${parts.month}-${parts.day}`, minutes: Number(parts.hour) * 60 + Number(parts.minute) }
}

/**
 * Mencatat gaji untuk satu tanggal. `pool` adalah pg Pool. Dikerjakan dalam satu transaksi dengan kunci advisory,
 * jadi dua proses yang berjalan bersamaan tidak membuat catatan ganda. Mengembalikan jumlah catatan baru.
 */
async function recordDailyPayroll(pool, date) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    // Kunci per tanggal; dilepas otomatis saat transaksi selesai.
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`gaji-harian:${date}`])

    const capsters = (
      await client.query(
        `WITH served AS (
           SELECT rl.id_capster FROM riwayat_layanan rl JOIN booking b ON b.id_booking=rl.id_booking
            WHERE rl.status_layanan='layanan selesai' AND b.tanggal_booking=$1::date
           UNION ALL SELECT id_capster FROM transaksi
            WHERE status_layanan='selesai' AND (created_at AT TIME ZONE '${ZONE}')::date=$1::date
         ) SELECT c.id_pengguna,c.nama_capster,c.id_cabang,count(*)::int AS heads
             FROM served s JOIN capster c ON c.id_capster=s.id_capster
            GROUP BY c.id_pengguna,c.nama_capster,c.id_cabang ORDER BY c.nama_capster`,
        [date],
      )
    ).rows

    // Cabang yang ada aktivitas hari itu. Admin hanya digaji kalau cabangnya sendiri buka; admin tanpa cabang digaji kalau cabang mana pun buka.
    const activeBranches = new Set(
      (
        await client.query(
          `SELECT id_cabang FROM booking WHERE tanggal_booking=$1::date AND status_booking<>'dibatalkan'
           UNION SELECT id_cabang FROM transaksi WHERE (created_at AT TIME ZONE '${ZONE}')::date=$1::date`,
          [date],
        )
      ).rows.map((row) => String(row.id_cabang)),
    )
    const anyActive = activeBranches.size > 0
    const admins = (await client.query(`SELECT id_pengguna,nama_lengkap,id_cabang FROM pengguna WHERE role='admin' AND status_aktif ORDER BY nama_lengkap`)).rows.filter((row) =>
      row.id_cabang == null ? anyActive : activeBranches.has(String(row.id_cabang)),
    )

    const entries = [
      ...capsters
        .filter((row) => row.id_pengguna != null && row.heads > 0)
        .map((row) => ({
          userId: row.id_pengguna,
          branchId: row.id_cabang,
          amount: capsterPay(row.heads),
          description: `Gaji otomatis capster ${row.nama_capster}: ${row.heads} kepala (${rupiah(CAPSTER_BASE)} + ${row.heads} x ${rupiah(CAPSTER_PER_HEAD)})`,
        })),
      ...admins.map((row) => ({
        userId: row.id_pengguna,
        branchId: row.id_cabang,
        amount: ADMIN_DAILY,
        description: `Gaji otomatis admin/kasir ${row.nama_lengkap}: ${rupiah(ADMIN_DAILY)} per hari`,
      })),
    ]

    let created = 0
    for (const entry of entries) {
      // id_pengguna diisi dengan karyawan yang digaji. Pasangan (gaji_untuk, gaji_tanggal) menjadi kunci anti ganda dan tidak
      // berubah walau owner mengedit tanggal atau kategori barisnya, jadi baris yang sudah diedit tidak dibuat ulang.
      const result = await client.query(
        `INSERT INTO pengeluaran(id_pengguna,kategori,deskripsi,nominal,tanggal_pengeluaran,id_cabang,otomatis,gaji_untuk,gaji_tanggal)
         VALUES($1::bigint,$2::varchar,$3::text,$4::numeric,$5::date,coalesce($6::bigint,cabang_bawaan()),true,$1::bigint,$5::date)
         ON CONFLICT (gaji_untuk,gaji_tanggal) WHERE gaji_untuk IS NOT NULL DO NOTHING`,
        [entry.userId, CATEGORY, entry.description, entry.amount, date, entry.branchId ?? null],
      )
      created += result.rowCount
    }
    await client.query('COMMIT')
    return created
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    throw error
  } finally {
    client.release()
  }
}

/**
 * Pengatur waktu: tiap menit mengecek jam Jakarta; sejak pukul `hour` (bawaan 22) gaji hari itu dicatat sekali.
 * Kalau server baru menyala setelah pukul 22.00 di hari yang sama, hari itu tetap dicatat. Hari-hari yang terlewat
 * saat server mati seharian tidak diisi mundur, supaya deploy tidak tiba-tiba menambah pengeluaran lama.
 * Mengembalikan fungsi untuk menghentikannya.
 */
function startPayrollScheduler({ pool, hour = 22, intervalMs = 60_000, clock = () => new Date(), record = recordDailyPayroll, log = console.log }) {
  let running = false
  let stopped = false
  let doneFor = null

  const tick = async () => {
    if (running || stopped) return
    const now = jakartaClock(clock())
    if (now.minutes < hour * 60 || doneFor === now.date) return
    running = true
    try {
      const created = await record(pool, now.date)
      doneFor = now.date
      log(`[gaji] ${now.date}: ${created} catatan gaji otomatis dibuat`)
    } catch (error) {
      // doneFor tidak diisi, jadi dicoba lagi menit berikutnya.
      console.error('[gaji] gagal mencatat gaji otomatis:', error.message)
    } finally {
      running = false
    }
  }

  const timer = setInterval(tick, intervalMs)
  timer.unref?.()
  void tick()
  return () => {
    stopped = true
    clearInterval(timer)
  }
}

/**
 * Menyalakan pengatur waktu dari environment. PAYROLL_AUTO=false mematikannya; PAYROLL_HOUR mengganti jam catat (0-23, bawaan 22).
 * Tanpa database (pool kosong) tidak melakukan apa-apa. Mengembalikan fungsi untuk menghentikannya.
 */
function startPayrollFromEnv(pool, env = process.env) {
  if (!pool) return () => {}
  if (env.PAYROLL_AUTO === 'false') {
    console.log('Gaji otomatis: dimatikan (PAYROLL_AUTO=false).')
    return () => {}
  }
  const configured = env.PAYROLL_HOUR === undefined || env.PAYROLL_HOUR === '' ? 22 : Number(env.PAYROLL_HOUR)
  const hour = Number.isInteger(configured) && configured >= 0 && configured <= 23 ? configured : 22
  if (hour !== configured) console.warn(`PAYROLL_HOUR="${env.PAYROLL_HOUR}" tidak valid, memakai pukul 22.`)
  console.log(`Gaji otomatis: dicatat tiap hari sejak pukul ${String(hour).padStart(2, '0')}.00 WIB (kategori "${CATEGORY}").`)
  return startPayrollScheduler({ pool, hour })
}

module.exports = { CATEGORY, capsterPay, jakartaClock, recordDailyPayroll, startPayrollScheduler, startPayrollFromEnv }

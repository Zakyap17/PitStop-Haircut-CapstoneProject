/**
 * Pengeluaran milik owner: edit dengan riwayat perubahan, serta template, impor, dan ekspor Excel (.xlsx).
 * Fungsi murni (validasi, pembaca/penulis Excel) dipisah dari rute supaya bisa dites tanpa database.
 * Rute dipasang dari router internal lewat registerExpenseRoutes().
 */
const ExcelJS = require('exceljs')

const CATEGORY_SUGGESTIONS = ['Gaji Karyawan', 'Sewa Tempat', 'Listrik dan Air', 'Perlengkapan', 'Peralatan', 'Promosi', 'Perawatan', 'Lain-lain']
const MAX_IMPORT_ROWS = 500
const MAX_AMOUNT = 99_999_999_999
const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const SHEET = 'Pengeluaran'
const HEADERS = ['Tanggal', 'Kategori', 'Nominal', 'Keterangan', 'Cabang']

const clean = (value) => String(value ?? '').trim()

/** Tanggal YYYY-MM-DD yang benar-benar ada di kalender (2026-02-30 ditolak). Mengembalikan null kalau tidak valid. */
function validDate(year, month, day) {
  const date = new Date(Date.UTC(year, month - 1, day))
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null
  if (year < 2000 || year > 2100) return null
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

/** Menerima sel tanggal Excel (Date), "2026-12-03", atau "03/12/2026" (hari/bulan/tahun). */
function parseDate(value) {
  if (value instanceof Date) return Number.isNaN(value.valueOf()) ? null : validDate(value.getUTCFullYear(), value.getUTCMonth() + 1, value.getUTCDate())
  const text = clean(value)
  let match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text)
  if (match) return validDate(Number(match[1]), Number(match[2]), Number(match[3]))
  match = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(text)
  if (match) return validDate(Number(match[3]), Number(match[2]), Number(match[1]))
  return null
}

/** Menerima angka, "1500000", "Rp 1.500.000", atau "1.500.000,50". Mengembalikan NaN kalau tidak dikenali. */
function parseAmount(value) {
  if (typeof value === 'number') return value
  let text = clean(value).replace(/^rp\.?\s*/i, '').replace(/\s/g, '')
  if (!text) return Number.NaN
  if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(text)) text = text.replace(/\./g, '').replace(',', '.')
  else if (/^\d+(,\d+)?$/.test(text)) text = text.replace(',', '.')
  else if (!/^\d+(\.\d+)?$/.test(text)) return Number.NaN
  return Number(text)
}

/** Isi sel Excel sebagai nilai biasa: teks kaya, rumus (hasilnya), dan tautan dibuka bungkusnya. */
function cellValue(cell) {
  const value = cell?.value
  if (value === null || value === undefined) return ''
  if (value instanceof Date || typeof value !== 'object') return value
  if (Array.isArray(value.richText)) return value.richText.map((part) => part.text).join('')
  if ('result' in value) return value.result ?? ''
  if ('text' in value) return value.text ?? ''
  return ''
}

function validateExpense(input) {
  const category = clean(input.category)
  const description = clean(input.description) || null
  const amount = Number(input.amount)
  const date = parseDate(input.date)
  if (!category || category.length > 120) return { error: 'Kategori wajib diisi (maksimal 120 karakter).' }
  if (!Number.isFinite(amount) || amount <= 0 || amount > MAX_AMOUNT) return { error: 'Nominal harus lebih dari 0 dan masuk akal.' }
  if (!date) return { error: 'Tanggal tidak valid. Pakai format TTTT-BB-HH.' }
  if (description && description.length > 1000) return { error: 'Keterangan maksimal 1000 karakter.' }
  return { category, description, amount: Math.round(amount * 100) / 100, date }
}

// ---------------------------------------------------------------------------------------------------------------- Excel

function styleHeader(row) {
  row.font = { bold: true, color: { argb: 'FFFFFFFF' } }
  row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F1F3D' } }
  row.alignment = { vertical: 'middle' }
  row.height = 22
}

/** Template impor: lembar Pengeluaran (kosong, siap diisi), lembar Petunjuk, dan lembar Daftar untuk pilihan kategori dan cabang. */
async function buildTemplate(branchNames) {
  const workbook = new ExcelJS.Workbook()
  workbook.creator = 'Pit Stop'

  const sheet = workbook.addWorksheet(SHEET, { views: [{ state: 'frozen', ySplit: 1 }] })
  sheet.columns = [
    { header: HEADERS[0], key: 'tanggal', width: 14, style: { numFmt: 'yyyy-mm-dd' } },
    { header: HEADERS[1], key: 'kategori', width: 24 },
    { header: HEADERS[2], key: 'nominal', width: 16, style: { numFmt: '#,##0' } },
    { header: HEADERS[3], key: 'keterangan', width: 44 },
    { header: HEADERS[4], key: 'cabang', width: 22 },
  ]
  styleHeader(sheet.getRow(1))

  const lists = workbook.addWorksheet('Daftar')
  lists.getCell('A1').value = 'Kategori umum'
  lists.getCell('B1').value = 'Cabang'
  lists.getRow(1).font = { bold: true }
  CATEGORY_SUGGESTIONS.forEach((name, index) => { lists.getCell(`A${index + 2}`).value = name })
  branchNames.forEach((name, index) => { lists.getCell(`B${index + 2}`).value = name })
  lists.getColumn(1).width = 24
  lists.getColumn(2).width = 24

  const categoryRange = `Daftar!$A$2:$A$${CATEGORY_SUGGESTIONS.length + 1}`
  const branchRange = `Daftar!$B$2:$B$${Math.max(branchNames.length, 1) + 1}`
  for (let row = 2; row <= MAX_IMPORT_ROWS + 1; row += 1) {
    sheet.getCell(`B${row}`).dataValidation = { type: 'list', allowBlank: true, formulae: [categoryRange], showErrorMessage: true, errorStyle: 'warning', errorTitle: 'Kategori baru', error: 'Kategori ini belum ada di daftar. Boleh dipakai kalau memang kategori baru.' }
    sheet.getCell(`C${row}`).dataValidation = { type: 'decimal', operator: 'greaterThan', allowBlank: true, formulae: [0], showErrorMessage: true, errorStyle: 'stop', errorTitle: 'Nominal', error: 'Isi angka lebih dari 0, tanpa "Rp".' }
    sheet.getCell(`E${row}`).dataValidation = { type: 'list', allowBlank: true, formulae: [branchRange], showErrorMessage: true, errorStyle: 'stop', errorTitle: 'Cabang', error: 'Pilih cabang dari daftar, atau kosongkan.' }
  }

  const guide = workbook.addWorksheet('Petunjuk')
  guide.getColumn(1).width = 110
  const lines = [
    'Cara mengisi template pengeluaran',
    '',
    '1. Isi satu pengeluaran per baris di lembar "Pengeluaran", mulai baris 2. Jangan mengubah judul kolom di baris 1.',
    '2. Tanggal: TTTT-BB-HH (contoh 2026-12-03) atau HH/BB/TTTT (contoh 03/12/2026). Wajib.',
    '3. Kategori: bebas diketik; pilihan umum ada di lembar "Daftar". Wajib.',
    '4. Nominal: angka rupiah tanpa "Rp" dan tanpa titik (contoh 1500000). Harus lebih dari 0. Wajib.',
    '5. Keterangan: catatan bebas. Boleh kosong.',
    '6. Cabang: pilih dari daftar cabang. Kalau kosong, dipakai cabang yang sedang dipilih di dashboard (atau cabang utama).',
    `7. Maksimal ${MAX_IMPORT_ROWS} baris per file. Satu baris yang salah membuat seluruh file ditolak, dan baris yang salah ditunjukkan nomornya.`,
    '8. Baris yang sama persis dengan pengeluaran yang sudah tercatat (tanggal, kategori, nominal, keterangan, cabang) dilewati supaya tidak ganda.',
    '',
    'Contoh isi satu baris:  2026-12-03 | Listrik dan Air | 850000 | Tagihan PLN November | Cabang Utama',
  ]
  lines.forEach((text, index) => { guide.getCell(`A${index + 1}`).value = text })
  guide.getCell('A1').font = { bold: true, size: 14 }
  guide.getColumn(1).alignment = { wrapText: true, vertical: 'top' }

  return Buffer.from(await workbook.xlsx.writeBuffer())
}

/** Ekspor daftar pengeluaran ke Excel dengan baris total. `rows` berasal dari query di rute ekspor. */
async function buildExport(rows) {
  const workbook = new ExcelJS.Workbook()
  workbook.creator = 'Pit Stop'
  const sheet = workbook.addWorksheet(SHEET, { views: [{ state: 'frozen', ySplit: 1 }] })
  sheet.columns = [
    { header: 'Tanggal', key: 'tanggal', width: 14, style: { numFmt: 'yyyy-mm-dd' } },
    { header: 'Kategori', key: 'kategori', width: 24 },
    { header: 'Keterangan', key: 'keterangan', width: 50 },
    { header: 'Nominal', key: 'nominal', width: 16, style: { numFmt: '#,##0' } },
    { header: 'Cabang', key: 'cabang', width: 22 },
    { header: 'Sumber', key: 'sumber', width: 16 },
    { header: 'Diubah', key: 'diubah', width: 10 },
  ]
  styleHeader(sheet.getRow(1))
  let total = 0
  for (const row of rows) {
    const [year, month, day] = String(row.tanggal).split('-').map(Number)
    const nominal = Number(row.nominal)
    total += nominal
    sheet.addRow({
      tanggal: new Date(Date.UTC(year, month - 1, day)),
      kategori: row.kategori,
      keterangan: row.deskripsi || '',
      nominal,
      cabang: row.nama_cabang || '',
      sumber: row.otomatis ? 'Gaji otomatis' : 'Manual',
      diubah: Number(row.jumlah_perubahan) > 0 ? 'Ya' : 'Tidak',
    })
  }
  if (rows.length) {
    const totalRow = sheet.addRow({ keterangan: 'Total', nominal: { formula: `SUM(D2:D${rows.length + 1})`, result: total } })
    totalRow.font = { bold: true }
  }
  return Buffer.from(await workbook.xlsx.writeBuffer())
}

/**
 * Membaca file impor. Mengembalikan { rows, errors }: baris yang valid (siap disimpan) dan kesalahan per nomor baris Excel.
 * `branches` = cabang aktif [{ id, name }], `defaultBranchId` dipakai kalau kolom Cabang kosong.
 */
async function parseImport(buffer, branches, defaultBranchId) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4 || buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
    return { fatal: 'File bukan Excel (.xlsx). Unduh template, isi, lalu unggah lagi.' }
  }
  const workbook = new ExcelJS.Workbook()
  try {
    await workbook.xlsx.load(buffer)
  } catch {
    return { fatal: 'File Excel tidak bisa dibaca. Pastikan formatnya .xlsx dan tidak rusak.' }
  }
  const sheet = workbook.getWorksheet(SHEET) || workbook.worksheets[0]
  if (!sheet) return { fatal: 'File Excel kosong.' }
  if (sheet.rowCount > MAX_IMPORT_ROWS * 4) return { fatal: `File terlalu besar. Maksimal ${MAX_IMPORT_ROWS} baris pengeluaran per file.` }

  // Kolom dicari dari judul di baris 1, jadi urutan kolom boleh berbeda dari template.
  const columns = {}
  sheet.getRow(1).eachCell((cell, index) => {
    const name = clean(cellValue(cell)).toLowerCase()
    if (name === 'tanggal') columns.date = index
    else if (name === 'kategori') columns.category = index
    else if (name === 'nominal') columns.amount = index
    else if (name === 'keterangan' || name === 'deskripsi') columns.description = index
    else if (name === 'cabang') columns.branch = index
  })
  const missing = [['date', 'Tanggal'], ['category', 'Kategori'], ['amount', 'Nominal']].filter(([key]) => !columns[key]).map(([, label]) => label)
  if (missing.length) return { fatal: `Judul kolom ${missing.join(', ')} tidak ditemukan di baris 1. Pakai template dari tombol Template.` }

  const byName = new Map(branches.map((branch) => [branch.name.toLowerCase(), branch]))
  const defaultBranch = branches.find((branch) => String(branch.id) === String(defaultBranchId)) || branches[0] || null
  const rows = []
  const errors = []
  for (let number = 2; number <= sheet.rowCount; number += 1) {
    const row = sheet.getRow(number)
    const raw = {
      date: columns.date ? cellValue(row.getCell(columns.date)) : '',
      category: columns.category ? cellValue(row.getCell(columns.category)) : '',
      amount: columns.amount ? cellValue(row.getCell(columns.amount)) : '',
      description: columns.description ? cellValue(row.getCell(columns.description)) : '',
      branch: columns.branch ? cellValue(row.getCell(columns.branch)) : '',
    }
    if (Object.values(raw).every((value) => clean(value) === '')) continue // baris kosong dilewati
    if (rows.length + errors.length >= MAX_IMPORT_ROWS) {
      return { fatal: `Maksimal ${MAX_IMPORT_ROWS} baris pengeluaran per file.` }
    }
    const checked = validateExpense({ category: raw.category, description: raw.description, amount: parseAmount(raw.amount), date: raw.date })
    if (checked.error) {
      errors.push({ row: number, message: checked.error })
      continue
    }
    let branch = defaultBranch
    if (clean(raw.branch)) {
      branch = byName.get(clean(raw.branch).toLowerCase())
      if (!branch) {
        errors.push({ row: number, message: `Cabang "${clean(raw.branch)}" tidak ditemukan atau tidak aktif.` })
        continue
      }
    }
    if (!branch) {
      errors.push({ row: number, message: 'Belum ada cabang aktif untuk menyimpan pengeluaran ini.' })
      continue
    }
    rows.push({ row: number, date: checked.date, category: checked.category, description: checked.description, amount: checked.amount, branchId: branch.id, branchName: branch.name })
  }
  if (!rows.length && !errors.length) return { fatal: 'Tidak ada baris pengeluaran di file ini. Isi mulai baris 2.' }
  return { rows, errors }
}

// ------------------------------------------------------------------------------------------------------------------ Edit

const FIELD_LABELS = { category: 'kategori', amount: 'nominal', date: 'tanggal', description: 'keterangan', branch: 'cabang' }

/** Membandingkan baris lama dengan nilai baru; hanya field yang berubah yang masuk ke riwayat. */
function diffExpense(before, after) {
  const changes = {}
  const note = (key, from, to) => { changes[FIELD_LABELS[key]] = { dari: from, ke: to } }
  if (before.kategori !== after.category) note('category', before.kategori, after.category)
  if (Number(before.nominal) !== after.amount) note('amount', Number(before.nominal), after.amount)
  if (String(before.tanggal) !== after.date) note('date', String(before.tanggal), after.date)
  if ((before.deskripsi || null) !== (after.description || null)) note('description', before.deskripsi || null, after.description || null)
  if (String(before.id_cabang) !== String(after.branchId)) note('branch', before.nama_cabang, after.branchName)
  return changes
}

/** Menggabungkan nilai yang dikirim (boleh sebagian) ke baris yang ada, lalu memvalidasinya. */
function mergeEdit(before, body) {
  const merged = validateExpense({
    category: body.category !== undefined ? body.category : before.kategori,
    description: body.description !== undefined ? body.description : before.deskripsi,
    amount: body.amount !== undefined ? body.amount : before.nominal,
    date: body.date !== undefined ? body.date : before.tanggal,
  })
  return merged
}

// ----------------------------------------------------------------------------------------------------------------- Rute

const LIST_SQL = `SELECT e.id_pengeluaran,e.kategori,e.deskripsi,e.nominal,to_char(e.tanggal_pengeluaran,'YYYY-MM-DD') AS tanggal_pengeluaran,
  e.id_cabang,c.nama_cabang,e.otomatis,
  (SELECT count(*) FROM pengeluaran_riwayat r WHERE r.id_pengeluaran=e.id_pengeluaran)::int AS jumlah_perubahan
  FROM pengeluaran e LEFT JOIN cabang c ON c.id_cabang=e.id_cabang`

/**
 * Memasang rute pengeluaran ke router internal. `deps` = pembantu milik router: { app, pool, requireDb, ownerOnly, asyncRoute, fail,
 * audit, branchScope, staffBranch }. Rute daftar dan tambah yang lama dipindahkan ke sini supaya semua urusan pengeluaran satu tempat.
 */
function registerExpenseRoutes({ app, pool, requireDb, ownerOnly, asyncRoute, fail, audit, branchScope, staffBranch }) {
  const activeBranches = async (db = pool) =>
    (await db.query('SELECT id_cabang::int AS id,nama_cabang AS name FROM cabang WHERE status_aktif ORDER BY id_cabang')).rows

  app.get('/api/internal/expenses', requireDb, ownerOnly, asyncRoute(async (req, res) => {
    const { rows } = await pool.query(`${LIST_SQL} WHERE ($1::bigint IS NULL OR e.id_cabang=$1::bigint) ORDER BY e.tanggal_pengeluaran DESC,e.id_pengeluaran DESC LIMIT 300`, [branchScope(req)])
    res.json({ expenses: rows })
  }))

  app.post('/api/internal/expenses', requireDb, ownerOnly, asyncRoute(async (req, res) => {
    const checked = validateExpense({ category: req.body?.category, description: req.body?.description, amount: req.body?.amount, date: req.body?.date })
    if (checked.error) return fail(res, 400, checked.error)
    const branchId = await staffBranch(pool, req.body?.branchId)
    if (!branchId) return fail(res, 400, 'Cabang tidak ditemukan atau tidak aktif.')
    const { rows } = await pool.query(
      'INSERT INTO pengeluaran(id_pengguna,kategori,deskripsi,nominal,tanggal_pengeluaran,id_cabang) VALUES($1,$2,$3,$4,$5,$6) RETURNING id_pengeluaran',
      [req.user.id, checked.category, checked.description, checked.amount, checked.date, branchId],
    )
    await audit(req.user.id, 'pengeluaran dicatat', 'pengeluaran', rows[0].id_pengeluaran)
    res.status(201).json({ expense: (await pool.query(`${LIST_SQL} WHERE e.id_pengeluaran=$1`, [rows[0].id_pengeluaran])).rows[0] })
  }))

  // Template dan ekspor didaftarkan sebelum rute ber-:id supaya "template" dan "export" tidak dibaca sebagai id.
  app.get('/api/internal/expenses/template', requireDb, ownerOnly, asyncRoute(async (req, res) => {
    const buffer = await buildTemplate((await activeBranches()).map((branch) => branch.name))
    res.setHeader('Content-Type', XLSX_TYPE)
    res.setHeader('Content-Disposition', 'attachment; filename="template-pengeluaran-pitstop.xlsx"')
    res.send(buffer)
  }))

  app.get('/api/internal/expenses/export', requireDb, ownerOnly, asyncRoute(async (req, res) => {
    const from = req.query.from ? parseDate(req.query.from) : null
    const to = req.query.to ? parseDate(req.query.to) : null
    if ((req.query.from && !from) || (req.query.to && !to)) return fail(res, 400, 'Rentang tanggal tidak valid.')
    const { rows } = await pool.query(
      `SELECT to_char(e.tanggal_pengeluaran,'YYYY-MM-DD') AS tanggal,e.kategori,e.deskripsi,e.nominal,c.nama_cabang,e.otomatis,
              (SELECT count(*) FROM pengeluaran_riwayat r WHERE r.id_pengeluaran=e.id_pengeluaran)::int AS jumlah_perubahan
         FROM pengeluaran e LEFT JOIN cabang c ON c.id_cabang=e.id_cabang
        WHERE ($1::bigint IS NULL OR e.id_cabang=$1::bigint) AND ($2::date IS NULL OR e.tanggal_pengeluaran>=$2::date) AND ($3::date IS NULL OR e.tanggal_pengeluaran<=$3::date)
        ORDER BY e.tanggal_pengeluaran,e.id_pengeluaran`,
      [branchScope(req), from, to],
    )
    const buffer = await buildExport(rows)
    const stamp = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
    res.setHeader('Content-Type', XLSX_TYPE)
    res.setHeader('Content-Disposition', `attachment; filename="pengeluaran-pitstop-${stamp}.xlsx"`)
    res.send(buffer)
  }))

  // Impor: file dikirim sebagai base64 di JSON ({ file }). Tanpa ?commit=1 hanya memeriksa (pratinjau); dengan ?commit=1 menyimpan
  // semuanya dalam satu transaksi atau tidak sama sekali.
  app.post('/api/internal/expenses/import', requireDb, ownerOnly, asyncRoute(async (req, res) => {
    const encoded = String(req.body?.file || '')
    if (!encoded || encoded.length > 2_900_000) return fail(res, 400, 'File Excel wajib diunggah (maksimal sekitar 2 MB).')
    const branches = await activeBranches()
    const scoped = branchScope(req)
    const defaultBranchId = scoped || (await staffBranch(pool, null))
    const parsed = await parseImport(Buffer.from(encoded, 'base64'), branches, defaultBranchId)
    if (parsed.fatal) return fail(res, 400, parsed.fatal)

    // Baris yang sama persis dengan data yang sudah ada dilewati, supaya mengunggah file yang sama dua kali tidak menggandakan.
    const key = (row) => [row.date, row.category.toLowerCase(), Number(row.amount).toFixed(2), (row.description || '').toLowerCase(), String(row.branchId)].join('|')
    const dates = [...new Set(parsed.rows.map((row) => row.date))]
    const existing = dates.length
      ? (await pool.query(
          `SELECT to_char(tanggal_pengeluaran,'YYYY-MM-DD') AS date,lower(kategori) AS category,nominal,lower(coalesce(deskripsi,'')) AS description,id_cabang
             FROM pengeluaran WHERE tanggal_pengeluaran=ANY($1::date[])`,
          [dates],
        )).rows
      : []
    const known = new Set(existing.map((row) => [row.date, row.category, Number(row.nominal).toFixed(2), row.description, String(row.id_cabang)].join('|')))
    const rows = parsed.rows.map((row) => ({ ...row, duplicate: known.has(key(row)) }))
    const summary = {
      total: rows.length,
      toSave: rows.filter((row) => !row.duplicate).length,
      duplicates: rows.filter((row) => row.duplicate).length,
      amount: rows.filter((row) => !row.duplicate).reduce((sum, row) => sum + row.amount, 0),
    }

    if (req.query.commit !== '1') return res.json({ rows: rows.slice(0, 200), errors: parsed.errors, summary, committed: false })
    if (parsed.errors.length) return res.status(422).json({ error: 'Masih ada baris yang salah. Perbaiki file lalu unggah lagi.', errors: parsed.errors, summary })

    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      const savedIds = []
      for (const row of rows.filter((item) => !item.duplicate)) {
        const saved = await client.query(
          'INSERT INTO pengeluaran(id_pengguna,kategori,deskripsi,nominal,tanggal_pengeluaran,id_cabang) VALUES($1,$2,$3,$4,$5,$6) RETURNING id_pengeluaran',
          [req.user.id, row.category, row.description, row.amount, row.date, row.branchId],
        )
        savedIds.push(saved.rows[0].id_pengeluaran)
      }
      // jejak_audit.id_objek wajib terisi: dipakai id pengeluaran pertama dari impor ini.
      if (savedIds.length) await audit(req.user.id, `pengeluaran diimpor (${savedIds.length} baris)`, 'pengeluaran', savedIds[0], client)
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {})
      throw error
    } finally {
      client.release()
    }
    res.status(201).json({ committed: true, summary, errors: [] })
  }))

  app.patch('/api/internal/expenses/:id', requireDb, ownerOnly, asyncRoute(async (req, res) => {
    const id = Number(req.params.id)
    if (!Number.isSafeInteger(id) || id < 1) return fail(res, 400, 'Id pengeluaran tidak valid.')
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      const found = await client.query(
        `SELECT e.id_pengeluaran,e.kategori,e.deskripsi,e.nominal,to_char(e.tanggal_pengeluaran,'YYYY-MM-DD') AS tanggal,e.id_cabang,c.nama_cabang
           FROM pengeluaran e LEFT JOIN cabang c ON c.id_cabang=e.id_cabang WHERE e.id_pengeluaran=$1 FOR UPDATE OF e`,
        [id],
      )
      const before = found.rows[0]
      if (!before) { await client.query('ROLLBACK'); return fail(res, 404, 'Pengeluaran tidak ditemukan.') }

      const merged = mergeEdit(before, req.body || {})
      if (merged.error) { await client.query('ROLLBACK'); return fail(res, 400, merged.error) }
      let branchId = before.id_cabang
      let branchName = before.nama_cabang
      if (req.body?.branchId !== undefined && String(req.body.branchId) !== String(before.id_cabang)) {
        const target = await staffBranch(client, req.body.branchId)
        if (!target) { await client.query('ROLLBACK'); return fail(res, 400, 'Cabang tidak ditemukan atau tidak aktif.') }
        branchId = target
        branchName = (await client.query('SELECT nama_cabang FROM cabang WHERE id_cabang=$1', [target])).rows[0]?.nama_cabang
      }
      const after = { ...merged, branchId, branchName }
      const changes = diffExpense(before, after)

      if (Object.keys(changes).length) {
        await client.query(
          'UPDATE pengeluaran SET kategori=$2,deskripsi=$3,nominal=$4,tanggal_pengeluaran=$5,id_cabang=$6 WHERE id_pengeluaran=$1',
          [id, after.category, after.description, after.amount, after.date, after.branchId],
        )
        await client.query('INSERT INTO pengeluaran_riwayat(id_pengeluaran,id_pengguna,perubahan) VALUES($1,$2,$3::jsonb)', [id, req.user.id, JSON.stringify(changes)])
        await audit(req.user.id, 'pengeluaran diubah', 'pengeluaran', id, client)
      }
      await client.query('COMMIT')
      const expense = (await pool.query(`${LIST_SQL} WHERE e.id_pengeluaran=$1`, [id])).rows[0]
      res.json({ expense, changed: Object.keys(changes).length > 0 })
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {})
      throw error
    } finally {
      client.release()
    }
  }))

  app.get('/api/internal/expenses/:id/history', requireDb, ownerOnly, asyncRoute(async (req, res) => {
    const id = Number(req.params.id)
    if (!Number.isSafeInteger(id) || id < 1) return fail(res, 400, 'Id pengeluaran tidak valid.')
    const { rows } = await pool.query(
      `SELECT r.id_riwayat,r.waktu,coalesce(u.nama_lengkap,'Sistem') AS nama_pengguna,r.perubahan
         FROM pengeluaran_riwayat r LEFT JOIN pengguna u ON u.id_pengguna=r.id_pengguna
        WHERE r.id_pengeluaran=$1 ORDER BY r.waktu DESC,r.id_riwayat DESC LIMIT 100`,
      [id],
    )
    res.json({ history: rows })
  }))
}

module.exports = { registerExpenseRoutes, parseDate, parseAmount, validateExpense, buildTemplate, buildExport, parseImport, diffExpense, mergeEdit, MAX_IMPORT_ROWS, CATEGORY_SUGGESTIONS }

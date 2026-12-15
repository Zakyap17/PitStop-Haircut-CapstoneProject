const { test, describe } = require('node:test')
const assert = require('node:assert/strict')
const ExcelJS = require('exceljs')
const { parseDate, parseAmount, validateExpense, buildTemplate, buildExport, parseImport, diffExpense, mergeEdit } = require('../src/internal/expenses')

const BRANCHES = [{ id: 1, name: 'Cabang Utama' }, { id: 2, name: 'Cabang Dua' }]

async function workbookBuffer(rows, headers = ['Tanggal', 'Kategori', 'Nominal', 'Keterangan', 'Cabang']) {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('Pengeluaran')
  sheet.addRow(headers)
  for (const row of rows) sheet.addRow(row)
  return Buffer.from(await workbook.xlsx.writeBuffer())
}

describe('parseDate', () => {
  test('menerima tiga bentuk tanggal dan menolak tanggal yang tidak ada', () => {
    assert.equal(parseDate('2026-12-03'), '2026-12-03')
    assert.equal(parseDate('03/12/2026'), '2026-12-03')
    assert.equal(parseDate('3-12-2026'), '2026-12-03')
    assert.equal(parseDate(new Date(Date.UTC(2026, 11, 3))), '2026-12-03')
    assert.equal(parseDate('2026-02-30'), null)
    assert.equal(parseDate('besok'), null)
    assert.equal(parseDate(''), null)
    assert.equal(parseDate('1999-01-01'), null)
  })
})

describe('parseAmount', () => {
  test('mengenali angka, Rp, dan pemisah ribuan Indonesia', () => {
    assert.equal(parseAmount(150000), 150000)
    assert.equal(parseAmount('150000'), 150000)
    assert.equal(parseAmount('Rp 1.500.000'), 1500000)
    assert.equal(parseAmount('Rp1.500.000,50'), 1500000.5)
    assert.equal(parseAmount('12,5'), 12.5)
    assert.ok(Number.isNaN(parseAmount('banyak')))
    assert.ok(Number.isNaN(parseAmount('')))
  })
})

describe('validateExpense', () => {
  test('menolak nominal nol, negatif, terlalu besar, kategori kosong, dan tanggal buruk', () => {
    const ok = { category: ' Listrik ', amount: 850000, date: '2026-12-03', description: ' PLN ' }
    assert.deepEqual(validateExpense(ok), { category: 'Listrik', description: 'PLN', amount: 850000, date: '2026-12-03' })
    for (const bad of [{ amount: 0 }, { amount: -5 }, { amount: 1e13 }, { amount: 'x' }, { category: '  ' }, { date: '2026-13-01' }]) {
      assert.ok(validateExpense({ ...ok, ...bad }).error, JSON.stringify(bad))
    }
    assert.equal(validateExpense({ ...ok, description: '   ' }).description, null)
  })
})

describe('impor Excel', () => {
  test('template bisa dibuka kembali dan kosong (tidak ada baris contoh yang ikut terimpor)', async () => {
    const template = await buildTemplate(['Cabang Utama', 'Cabang Dua'])
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(template)
    assert.deepEqual(workbook.worksheets.map((sheet) => sheet.name), ['Pengeluaran', 'Daftar', 'Petunjuk'])
    assert.deepEqual(workbook.getWorksheet('Pengeluaran').getRow(1).values.slice(1), ['Tanggal', 'Kategori', 'Nominal', 'Keterangan', 'Cabang'])
    const parsed = await parseImport(template, BRANCHES, 1)
    assert.match(parsed.fatal, /Tidak ada baris pengeluaran/)
  })

  test('baris valid terbaca lengkap, cabang kosong memakai cabang bawaan, baris kosong dilewati', async () => {
    const buffer = await workbookBuffer([
      [new Date(Date.UTC(2026, 11, 3)), 'Listrik dan Air', 850000, 'Tagihan PLN', 'Cabang Dua'],
      ['2026-12-04', 'Perlengkapan', 'Rp 120.000', null, null],
      [null, null, null, null, null],
      ['05/12/2026', 'Promosi', 75000, 'Spanduk', 'cabang utama'],
    ])
    const parsed = await parseImport(buffer, BRANCHES, 1)
    assert.deepEqual(parsed.errors, [])
    assert.equal(parsed.rows.length, 3)
    assert.deepEqual(parsed.rows.map((row) => [row.row, row.date, row.category, row.amount, row.branchId]), [
      [2, '2026-12-03', 'Listrik dan Air', 850000, 2],
      [3, '2026-12-04', 'Perlengkapan', 120000, 1],
      [5, '2026-12-05', 'Promosi', 75000, 1],
    ])
    assert.equal(parsed.rows[0].description, 'Tagihan PLN')
    assert.equal(parsed.rows[1].description, null)
  })

  test('kesalahan dilaporkan per nomor baris Excel', async () => {
    const buffer = await workbookBuffer([
      ['2026-12-03', 'Listrik', 850000, '', ''],
      ['kemarin', 'Listrik', 100, '', ''],
      ['2026-12-03', 'Listrik', -4, '', ''],
      ['2026-12-03', '', 100, '', ''],
      ['2026-12-03', 'Listrik', 100, '', 'Cabang Hantu'],
    ])
    const parsed = await parseImport(buffer, BRANCHES, 1)
    assert.equal(parsed.rows.length, 1)
    assert.deepEqual(parsed.errors.map((error) => error.row), [3, 4, 5, 6])
    assert.match(parsed.errors[3].message, /Cabang Hantu/)
  })

  test('urutan kolom boleh berbeda; judul wajib hilang = ditolak; file bukan xlsx = ditolak', async () => {
    const shuffled = await workbookBuffer([[300000, 'Sewa', '2026-12-01']], ['Nominal', 'Kategori', 'Tanggal'])
    const parsed = await parseImport(shuffled, BRANCHES, 1)
    assert.equal(parsed.rows[0].amount, 300000)
    assert.equal(parsed.rows[0].category, 'Sewa')

    const noTitle = await workbookBuffer([['2026-12-01', 'Sewa']], ['Tanggal', 'Kategori'])
    assert.match((await parseImport(noTitle, BRANCHES, 1)).fatal, /Nominal/)
    assert.match((await parseImport(Buffer.from('bukan excel'), BRANCHES, 1)).fatal, /bukan Excel/)
    assert.match((await parseImport(Buffer.from('PK-tapi-rusak'), BRANCHES, 1)).fatal, /tidak bisa dibaca/)
  })

  test('lebih dari 500 baris ditolak', async () => {
    const rows = Array.from({ length: 501 }, () => ['2026-12-03', 'Kopi', 1000, '', ''])
    assert.match((await parseImport(await workbookBuffer(rows), BRANCHES, 1)).fatal, /Maksimal 500/)
  })
})

describe('ekspor Excel', () => {
  test('berisi semua baris, sumber, penanda diubah, dan total', async () => {
    const buffer = await buildExport([
      { tanggal: '2026-12-03', kategori: 'Gaji Karyawan', deskripsi: 'Gaji otomatis', nominal: '130000.00', nama_cabang: 'Cabang Utama', otomatis: true, jumlah_perubahan: 1 },
      { tanggal: '2026-12-04', kategori: 'Listrik', deskripsi: null, nominal: '850000.00', nama_cabang: 'Cabang Dua', otomatis: false, jumlah_perubahan: 0 },
    ])
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(buffer)
    const sheet = workbook.getWorksheet('Pengeluaran')
    assert.deepEqual(sheet.getRow(1).values.slice(1), ['Tanggal', 'Kategori', 'Keterangan', 'Nominal', 'Cabang', 'Sumber', 'Diubah'])
    assert.equal(sheet.getRow(2).getCell(4).value, 130000)
    assert.equal(sheet.getRow(2).getCell(6).value, 'Gaji otomatis')
    assert.equal(sheet.getRow(2).getCell(7).value, 'Ya')
    assert.equal(sheet.getRow(3).getCell(6).value, 'Manual')
    assert.equal(sheet.getRow(3).getCell(7).value, 'Tidak')
    assert.equal(sheet.getRow(4).getCell(4).value.result, 980000)
  })

  test('daftar kosong tetap menghasilkan file dengan judul', async () => {
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(await buildExport([]))
    assert.equal(workbook.getWorksheet('Pengeluaran').rowCount, 1)
  })
})

describe('edit dan riwayat perubahan', () => {
  const before = { kategori: 'Gaji Karyawan', deskripsi: 'Gaji otomatis capster Rizky', nominal: '130000.00', tanggal: '2026-12-03', id_cabang: '1', nama_cabang: 'Cabang Utama' }

  test('hanya field yang benar-benar berubah masuk riwayat, lama ke baru', () => {
    const merged = mergeEdit(before, { amount: 150000, description: 'Koreksi: tambah bonus' })
    const changes = diffExpense(before, { ...merged, branchId: '1', branchName: 'Cabang Utama' })
    assert.deepEqual(changes, {
      nominal: { dari: 130000, ke: 150000 },
      keterangan: { dari: 'Gaji otomatis capster Rizky', ke: 'Koreksi: tambah bonus' },
    })
  })

  test('tidak ada perubahan = riwayat kosong; pindah cabang tercatat dengan nama cabang', () => {
    const same = mergeEdit(before, { amount: 130000, category: 'Gaji Karyawan' })
    assert.deepEqual(diffExpense(before, { ...same, branchId: '1', branchName: 'Cabang Utama' }), {})
    const moved = diffExpense(before, { ...same, branchId: 2, branchName: 'Cabang Dua' })
    assert.deepEqual(moved, { cabang: { dari: 'Cabang Utama', ke: 'Cabang Dua' } })
  })

  test('nilai tidak valid saat edit ditolak dan data lama tidak berubah', () => {
    assert.ok(mergeEdit(before, { amount: 0 }).error)
    assert.ok(mergeEdit(before, { date: '2026-02-31' }).error)
    assert.ok(mergeEdit(before, { category: '' }).error)
  })
})

'use client'

import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react'
import { Download, FileSpreadsheet, History, Pencil, Plus, Upload } from 'lucide-react'
import { Modal, Notice, SearchBox, dateLabel, input, message, money, primary } from '@/components/internal/owner-data-management'
import { internalApi, internalDownload, type Branch } from '@/lib/internal-api'

type Expense = {
  id_pengeluaran: number | string
  kategori: string
  deskripsi: string | null
  nominal: string | number
  tanggal_pengeluaran: string
  id_cabang: number | string | null
  nama_cabang: string | null
  /** Dibuat sistem (gaji harian pukul 22.00), bukan diketik owner. */
  otomatis: boolean
  jumlah_perubahan: number
}

type HistoryEntry = { id_riwayat: number | string; waktu: string; nama_pengguna: string; perubahan: Record<string, { dari: unknown; ke: unknown }> }
type ImportRow = { row: number; date: string; category: string; description: string | null; amount: number; branchName: string; duplicate: boolean }
type ImportPreview = { rows: ImportRow[]; errors: { row: number; message: string }[]; summary: { total: number; toSave: number; duplicates: number; amount: number } }

type Dialog = { kind: 'form'; expense: Expense | null } | { kind: 'history'; expense: Expense } | { kind: 'import' } | null

const secondary = 'inline-flex items-center justify-center gap-2 rounded-lg border border-border px-3.5 py-2.5 text-sm font-medium hover:bg-muted disabled:opacity-60'
const MAX_FILE_BYTES = 2 * 1024 * 1024

function today() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '')
    reader.onerror = () => reject(new Error('File tidak bisa dibaca.'))
    reader.readAsDataURL(file)
  })
}

/** Nilai di riwayat ditampilkan sesuai jenisnya: nominal sebagai rupiah, tanggal sebagai tanggal. */
function historyValue(field: string, value: unknown) {
  if (value === null || value === undefined || value === '') return '(kosong)'
  if (field === 'nominal') return money(value)
  if (field === 'tanggal') return dateLabel(value)
  return String(value)
}

export function ExpensesManagement() {
  const [rows, setRows] = useState<Expense[]>([])
  const [branches, setBranches] = useState<Branch[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [query, setQuery] = useState('')
  const [dialog, setDialog] = useState<Dialog>(null)

  useEffect(() => {
    internalApi<{ branches: Branch[] }>('/api/internal/branches')
      .then((result) => setBranches(result.branches.filter((branch) => branch.status_aktif)))
      .catch(() => setBranches([]))
  }, [])

  const refresh = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      setRows((await internalApi<{ expenses: Expense[] }>('/api/internal/expenses')).expenses)
    } catch (failure) {
      setError(message(failure, 'Pengeluaran gagal dimuat.'))
    } finally {
      setLoading(false)
    }
  }, [])
  useEffect(() => {
    void refresh()
  }, [refresh])

  async function download(path: string, fallbackName: string) {
    setError('')
    setNotice('')
    setBusy(true)
    try {
      await internalDownload(path, fallbackName)
    } catch (failure) {
      setError(message(failure, 'Unduhan gagal.'))
    } finally {
      setBusy(false)
    }
  }

  const close = () => {
    setDialog(null)
    setError('')
  }
  const visible = rows.filter((row) => `${row.kategori} ${row.deskripsi ?? ''} ${row.tanggal_pengeluaran}`.toLowerCase().includes(query.toLowerCase()))

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold">Daftar pengeluaran</h2>
          <p className="mt-1 text-sm text-muted-foreground">Catat, ubah, dan impor pengeluaran. Setiap perubahan tersimpan di riwayat.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={busy} onClick={() => void download('/api/internal/expenses/template', 'template-pengeluaran-pitstop.xlsx')} className={secondary}>
            <FileSpreadsheet size={16} aria-hidden="true" />
            Template
          </button>
          <button type="button" onClick={() => { setError(''); setNotice(''); setDialog({ kind: 'import' }) }} className={secondary}>
            <Upload size={16} aria-hidden="true" />
            Impor
          </button>
          <button type="button" disabled={busy} onClick={() => void download('/api/internal/expenses/export', 'pengeluaran-pitstop.xlsx')} className={secondary}>
            <Download size={16} aria-hidden="true" />
            Ekspor
          </button>
          <button type="button" onClick={() => { setError(''); setNotice(''); setDialog({ kind: 'form', expense: null }) }} className={primary}>
            <Plus size={17} aria-hidden="true" />
            Tambah
          </button>
        </div>
      </header>

      <Notice error={dialog ? '' : error} notice={notice} />
      <SearchBox value={query} onChange={setQuery} />

      <section className="overflow-hidden rounded-xl border border-border bg-card">
        <div className="divide-y divide-border">
          {loading ? (
            <p className="p-5 text-sm text-muted-foreground">Memuat pengeluaran…</p>
          ) : visible.length === 0 ? (
            <p className="p-5 text-sm text-muted-foreground">Belum ada catatan pengeluaran.</p>
          ) : (
            visible.map((row) => (
              <article key={String(row.id_pengeluaran)} className="flex flex-wrap items-center justify-between gap-4 p-4">
                <div className="min-w-0">
                  <h3 className="flex flex-wrap items-center gap-2 font-semibold">
                    {row.kategori}
                    {row.otomatis && <span className="rounded-full bg-blue-100 px-2 py-0.5 text-[11px] font-medium text-blue-800">Otomatis</span>}
                    {row.jumlah_perubahan > 0 && (
                      <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-900">
                        {row.otomatis ? 'Diubah manual' : 'Diubah'} · {row.jumlah_perubahan}×
                      </span>
                    )}
                  </h3>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {row.deskripsi || 'Tanpa keterangan'} · {dateLabel(row.tanggal_pengeluaran)}
                    {branches.length > 1 && row.nama_cabang ? ` · ${row.nama_cabang}` : ''}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <strong className="mr-2 text-sm">{money(row.nominal)}</strong>
                  {row.jumlah_perubahan > 0 && (
                    <button type="button" aria-label={`Riwayat perubahan ${row.kategori}`} title="Riwayat perubahan" onClick={() => setDialog({ kind: 'history', expense: row })} className={`${secondary} px-2.5`}>
                      <History size={16} aria-hidden="true" />
                    </button>
                  )}
                  <button type="button" aria-label={`Ubah ${row.kategori}`} title="Ubah" onClick={() => { setError(''); setNotice(''); setDialog({ kind: 'form', expense: row }) }} className={`${secondary} px-2.5`}>
                    <Pencil size={16} aria-hidden="true" />
                  </button>
                </div>
              </article>
            ))
          )}
        </div>
      </section>

      {dialog?.kind === 'form' && (
        <ExpenseForm
          expense={dialog.expense}
          branches={branches}
          error={error}
          onClose={close}
          onSaved={async (text) => {
            setDialog(null)
            setNotice(text)
            await refresh()
          }}
          setError={setError}
        />
      )}
      {dialog?.kind === 'history' && <HistoryDialog expense={dialog.expense} onClose={close} />}
      {dialog?.kind === 'import' && (
        <ImportDialog
          onClose={close}
          onDownloadTemplate={() => void download('/api/internal/expenses/template', 'template-pengeluaran-pitstop.xlsx')}
          onImported={async (text) => {
            setDialog(null)
            setNotice(text)
            await refresh()
          }}
        />
      )}
    </div>
  )
}

function ExpenseForm({
  expense,
  branches,
  error,
  setError,
  onClose,
  onSaved,
}: {
  expense: Expense | null
  branches: Branch[]
  error: string
  setError: (value: string) => void
  onClose: () => void
  onSaved: (notice: string) => Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  const editing = expense !== null

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    const form = new FormData(event.currentTarget)
    const body = JSON.stringify({
      category: String(form.get('category') || '').trim(),
      description: String(form.get('description') || '').trim(),
      amount: Number(form.get('amount')),
      date: String(form.get('date') || ''),
      branchId: Number(form.get('branchId')) || undefined,
    })
    try {
      if (editing) {
        const result = await internalApi<{ changed: boolean }>(`/api/internal/expenses/${expense.id_pengeluaran}`, { method: 'PATCH', body })
        await onSaved(result.changed ? 'Perubahan disimpan dan dicatat di riwayat.' : 'Tidak ada yang berubah.')
      } else {
        await internalApi('/api/internal/expenses', { method: 'POST', body })
        await onSaved('Pengeluaran berhasil dicatat.')
      }
    } catch (failure) {
      setError(message(failure, 'Pengeluaran gagal disimpan.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal title={editing ? 'Ubah pengeluaran' : 'Catat pengeluaran'} close={onClose}>
      <form key={String(expense?.id_pengeluaran ?? 'baru')} onSubmit={(event) => void submit(event)} className="grid gap-4 p-5">
        {error && (
          <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">
            {error}
          </p>
        )}
        {expense?.otomatis && (
          <p className="rounded-lg bg-blue-50 p-3 text-sm text-blue-900">
            Baris ini dibuat otomatis oleh sistem (gaji harian). Kalau kamu ubah, barisnya ditandai &ldquo;Diubah manual&rdquo; dan tidak ditimpa lagi oleh pencatat gaji.
          </p>
        )}
        <label className="grid gap-1.5 text-sm">
          Kategori
          <input name="category" required maxLength={120} defaultValue={expense?.kategori ?? ''} className={input} />
        </label>
        <label className="grid gap-1.5 text-sm">
          Nominal (Rp)
          <input name="amount" required type="number" min="1" step="1" defaultValue={expense ? Math.round(Number(expense.nominal)) : ''} className={input} />
        </label>
        <label className="grid gap-1.5 text-sm">
          Tanggal
          <input name="date" required type="date" defaultValue={expense?.tanggal_pengeluaran ?? today()} className={input} />
        </label>
        {branches.length > 1 && (
          <label className="grid gap-1.5 text-sm">
            Cabang
            <select name="branchId" required defaultValue={String(expense?.id_cabang ?? branches[0]?.id_cabang ?? '')} className={input}>
              {branches.map((branch) => (
                <option key={String(branch.id_cabang)} value={String(branch.id_cabang)}>
                  {branch.nama_cabang}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="grid gap-1.5 text-sm">
          Keterangan
          <textarea name="description" rows={3} maxLength={1000} defaultValue={expense?.deskripsi ?? ''} className={input} />
        </label>
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded-lg border border-border px-4 py-2.5 text-sm">
            Batal
          </button>
          <button disabled={busy} className={primary}>
            {busy ? 'Menyimpan…' : editing ? 'Simpan perubahan' : 'Simpan pengeluaran'}
          </button>
        </div>
      </form>
    </Modal>
  )
}

function HistoryDialog({ expense, onClose }: { expense: Expense; onClose: () => void }) {
  const [entries, setEntries] = useState<HistoryEntry[] | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    internalApi<{ history: HistoryEntry[] }>(`/api/internal/expenses/${expense.id_pengeluaran}/history`)
      .then((result) => setEntries(result.history))
      .catch((failure) => setError(message(failure, 'Riwayat gagal dimuat.')))
  }, [expense.id_pengeluaran])

  return (
    <Modal title={`Riwayat perubahan · ${expense.kategori}`} close={onClose}>
      <div className="grid gap-4 p-5">
        {error && (
          <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">
            {error}
          </p>
        )}
        {!entries && !error && <p className="text-sm text-muted-foreground">Memuat riwayat…</p>}
        {entries?.length === 0 && <p className="text-sm text-muted-foreground">Belum ada perubahan.</p>}
        <ol className="grid gap-3">
          {entries?.map((entry) => (
            <li key={String(entry.id_riwayat)} className="rounded-xl border border-border p-4">
              <p className="text-sm font-semibold">{entry.nama_pengguna}</p>
              <p className="text-xs text-muted-foreground">{new Date(entry.waktu).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Jakarta' })} WIB</p>
              <ul className="mt-2 grid gap-1 text-sm">
                {Object.entries(entry.perubahan).map(([field, change]) => (
                  <li key={field}>
                    <span className="capitalize text-muted-foreground">{field}:</span> {historyValue(field, change.dari)} <span aria-label="menjadi">→</span> <strong>{historyValue(field, change.ke)}</strong>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ol>
        <div className="flex justify-end">
          <button type="button" onClick={onClose} className="rounded-lg border border-border px-4 py-2.5 text-sm">
            Tutup
          </button>
        </div>
      </div>
    </Modal>
  )
}

function ImportDialog({ onClose, onImported, onDownloadTemplate }: { onClose: () => void; onImported: (notice: string) => Promise<void>; onDownloadTemplate: () => void }) {
  const fileRef = useRef<HTMLInputElement>(null)
  const [encoded, setEncoded] = useState('')
  const [fileName, setFileName] = useState('')
  const [preview, setPreview] = useState<ImportPreview | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function choose(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    setPreview(null)
    setError('')
    if (!file) return
    if (!/\.xlsx$/i.test(file.name)) return setError('Pilih file Excel berformat .xlsx (unduh template dari tombol Template).')
    if (file.size > MAX_FILE_BYTES) return setError('File terlalu besar. Maksimal 2 MB.')
    setBusy(true)
    try {
      const base64 = await fileToBase64(file)
      setEncoded(base64)
      setFileName(file.name)
      setPreview(await internalApi<ImportPreview>('/api/internal/expenses/import', { method: 'POST', body: JSON.stringify({ file: base64 }) }))
    } catch (failure) {
      setError(message(failure, 'File gagal diperiksa.'))
    } finally {
      setBusy(false)
    }
  }

  async function save() {
    if (busy || !preview) return
    setBusy(true)
    setError('')
    try {
      const result = await internalApi<{ summary: ImportPreview['summary'] }>('/api/internal/expenses/import?commit=1', { method: 'POST', body: JSON.stringify({ file: encoded }) })
      const skipped = result.summary.duplicates ? ` ${result.summary.duplicates} baris dilewati karena sudah ada.` : ''
      await onImported(`${result.summary.toSave} pengeluaran berhasil diimpor.${skipped}`)
    } catch (failure) {
      setError(message(failure, 'Impor gagal.'))
      setBusy(false)
    }
  }

  const canSave = preview !== null && preview.errors.length === 0 && preview.summary.toSave > 0

  return (
    <Modal title="Impor pengeluaran dari Excel" close={onClose}>
      <div className="grid gap-4 p-5">
        <p className="text-sm text-muted-foreground">
          Isi pengeluaran di template, lalu unggah di sini. File diperiksa dulu; tidak ada yang tersimpan sebelum kamu menekan Simpan.{' '}
          <button type="button" onClick={onDownloadTemplate} className="underline underline-offset-4">
            Unduh template
          </button>
        </p>

        <label className="grid gap-1.5 text-sm">
          File Excel (.xlsx)
          <input ref={fileRef} type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(event) => void choose(event)} className={input} />
        </label>

        {error && (
          <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">
            {error}
          </p>
        )}
        {busy && !preview && <p className="text-sm text-muted-foreground">Memeriksa file…</p>}

        {preview && (
          <div className="grid gap-3" aria-live="polite">
            <p className="text-sm">
              <strong>{fileName}</strong>: {preview.summary.toSave} baris siap disimpan (total {money(preview.summary.amount)})
              {preview.summary.duplicates > 0 && `, ${preview.summary.duplicates} baris dilewati karena sudah ada`}
              {preview.errors.length > 0 && `, ${preview.errors.length} baris salah`}.
            </p>

            {preview.errors.length > 0 && (
              <div role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">
                <p className="font-semibold">Perbaiki baris ini di Excel, lalu unggah lagi:</p>
                <ul className="mt-1 grid gap-0.5">
                  {preview.errors.slice(0, 12).map((item) => (
                    <li key={item.row}>
                      Baris {item.row}: {item.message}
                    </li>
                  ))}
                  {preview.errors.length > 12 && <li>…dan {preview.errors.length - 12} baris lainnya.</li>}
                </ul>
              </div>
            )}

            {preview.rows.length > 0 && (
              <div className="max-h-56 overflow-auto rounded-lg border border-border">
                <table className="w-full text-left text-sm">
                  <thead className="sticky top-0 bg-muted text-xs text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2 font-medium">Baris</th>
                      <th className="px-3 py-2 font-medium">Tanggal</th>
                      <th className="px-3 py-2 font-medium">Kategori</th>
                      <th className="px-3 py-2 text-right font-medium">Nominal</th>
                      <th className="px-3 py-2 font-medium">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {preview.rows.slice(0, 50).map((row) => (
                      <tr key={row.row} className={row.duplicate ? 'text-muted-foreground' : undefined}>
                        <td className="px-3 py-2">{row.row}</td>
                        <td className="px-3 py-2">{dateLabel(row.date)}</td>
                        <td className="px-3 py-2">{row.category}</td>
                        <td className="px-3 py-2 text-right">{money(row.amount)}</td>
                        <td className="px-3 py-2">{row.duplicate ? 'Sudah ada, dilewati' : 'Baru'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded-lg border border-border px-4 py-2.5 text-sm">
            Batal
          </button>
          <button type="button" disabled={busy || !canSave} onClick={() => void save()} className={primary}>
            {busy && preview ? 'Menyimpan…' : preview ? `Simpan ${preview.summary.toSave} baris` : 'Simpan'}
          </button>
        </div>
      </div>
    </Modal>
  )
}

'use client'

// Halaman capster: "Jadwal saya" dan "Riwayat layanan" digabung jadi satu. Jadwal yang masih berjalan ada di tab Hari ini dan
// Mendatang, layanan yang sudah selesai ada di tab Riwayat, jadi capster tidak perlu pindah halaman untuk melihat keduanya.

import { useCallback, useEffect, useMemo, useState } from 'react'
import { internalApi } from '@/lib/internal-api'
import { btn } from '@/components/internal/button-styles'

type Row = Record<string, any>
type Tab = 'hari-ini' | 'mendatang' | 'riwayat'

const CONFIRMED = ['dikonfirmasi', 'terkonfirmasi', 'confirmed', 'menunggu antrean']
const STARTED = ['layanan dimulai', 'layanan selesai']
const SERVICE_LABEL: Record<string, string> = {
  'belum dimulai': 'Belum dimulai',
  'layanan dimulai': 'Sedang dilayani',
  'layanan selesai': 'Selesai',
  'customer terlambat': 'Customer terlambat',
  dibatalkan: 'Dibatalkan',
}

const jakartaToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
const jakartaTime = () => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date())
const dayLabel = (value: unknown) => new Intl.DateTimeFormat('id-ID', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${String(value).slice(0, 10)}T12:00:00Z`))
const hhmm = (value: unknown) => String(value ?? '').slice(0, 5)

export function CapsterSchedulePage({ initialTab = 'hari-ini' }: { initialTab?: Tab }) {
  const [tab, setTab] = useState<Tab>(initialTab)
  const [schedule, setSchedule] = useState<Row[]>([])
  const [history, setHistory] = useState<Row[]>([])
  const [loading, setLoading] = useState(true)
  const [busyKey, setBusyKey] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [, setTick] = useState(0)

  const refresh = useCallback(async () => {
    setError('')
    try {
      const [s, h] = await Promise.all([
        internalApi<{ schedule: Row[] }>('/api/internal/capster/schedule'),
        internalApi<{ history: Row[] }>('/api/internal/capster/history'),
      ])
      setSchedule(s.schedule)
      setHistory(h.history)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Jadwal gagal dimuat.')
    } finally {
      setLoading(false)
    }
  }, [])
  useEffect(() => { void refresh() }, [refresh])
  // Tombol "Customer terlambat" bergantung pada jam sekarang, jadi tampilan disegarkan tiap menit.
  useEffect(() => {
    const timer = setInterval(() => setTick((value) => value + 1), 60_000)
    return () => clearInterval(timer)
  }, [])

  const today = jakartaToday()
  const now = jakartaTime()
  const todayRows = useMemo(() => schedule.filter((row) => String(row.tanggal_booking).slice(0, 10) <= today), [schedule, today])
  const upcomingRows = useMemo(() => schedule.filter((row) => String(row.tanggal_booking).slice(0, 10) > today), [schedule, today])

  const act = async (row: Row, action: 'start' | 'complete' | 'no-show') => {
    const key = `${row.id_transaksi ? 't' : 'b'}${row.id_transaksi ?? row.id_booking}`
    if (busyKey) return
    setBusyKey(key)
    setError('')
    setNotice('')
    try {
      const path = row.id_transaksi ? `/api/internal/capster/transactions/${row.id_transaksi}/status` : `/api/internal/capster/bookings/${row.id_booking}/status`
      await internalApi(path, { method: 'PATCH', body: JSON.stringify({ action }) })
      setNotice(action === 'start' ? 'Layanan dimulai.' : action === 'complete' ? 'Layanan selesai. Pendapatan hari ini sudah bertambah.' : 'Booking ditandai customer terlambat. Admin akan mengatur jadwal baru.')
      await refresh()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Perubahan gagal.')
    } finally {
      setBusyKey('')
    }
  }

  const tabs: [Tab, string, number][] = [['hari-ini', 'Hari ini', todayRows.length], ['mendatang', 'Mendatang', upcomingRows.length], ['riwayat', 'Riwayat', history.length]]
  const tabClass = (active: boolean) => `rounded-lg px-3 py-1.5 text-sm ${active ? 'bg-primary font-semibold text-white' : 'border border-border text-muted-foreground hover:bg-soft/70'}`

  const actions = (row: Row) => {
    const key = `${row.id_transaksi ? 't' : 'b'}${row.id_transaksi ?? row.id_booking}`
    const started = STARTED.includes(String(row.status_layanan))
    const canStart = CONFIRMED.includes(String(row.status_booking)) && !started && String(row.tanggal_booking).slice(0, 10) <= today
    const canLate = !row.id_transaksi && canStart && String(row.tanggal_booking).slice(0, 10) === today && hhmm(row.jam_mulai) <= now
    return (
      <div className="flex flex-wrap gap-2">
        {canStart && <button disabled={Boolean(busyKey)} onClick={() => void act(row, 'start')} className={btn.action}>{busyKey === key ? 'Memproses…' : 'Mulai'}</button>}
        {row.status_layanan === 'layanan dimulai' && <button disabled={Boolean(busyKey)} onClick={() => void act(row, 'complete')} className={btn.action}>{busyKey === key ? 'Memproses…' : 'Selesai'}</button>}
        {canLate && <button disabled={Boolean(busyKey)} onClick={() => void act(row, 'no-show')} className={btn.danger}>Customer terlambat</button>}
        {!canStart && row.status_layanan !== 'layanan dimulai' && <span className="text-xs text-muted-foreground">{String(row.tanggal_booking).slice(0, 10) > today ? 'Belum waktunya' : '—'}</span>}
      </div>
    )
  }

  const scheduleTable = (rows: Row[], empty: string) => rows.length === 0 ? <p className="p-5 text-sm text-muted-foreground">{empty}</p> : (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[760px] text-left text-sm">
        <thead className="bg-muted/50 text-xs text-muted-foreground">
          <tr>{['Tanggal', 'Jam', 'Pelanggan', 'Layanan', 'Status', 'Aksi'].map((label) => <th key={label} className="px-4 py-3 font-medium">{label}</th>)}</tr>
        </thead>
        <tbody className="divide-y divide-border">
          {rows.map((row) => (
            <tr key={`${row.id_transaksi ? 't' : 'b'}${row.id_transaksi ?? row.id_booking}`}>
              <td className="whitespace-nowrap px-4 py-3">{dayLabel(row.tanggal_booking)}{String(row.tanggal_booking).slice(0, 10) < today && <><br /><span className="text-xs text-amber-700">Belum diselesaikan</span></>}</td>
              <td className="whitespace-nowrap px-4 py-3">{hhmm(row.jam_mulai)}{row.id_transaksi && <><br /><span className="text-xs text-muted-foreground">Walk-in</span></>}</td>
              <td className="px-4 py-3">{row.nama_customer || '—'}<br /><span className="text-xs text-muted-foreground">{row.no_whatsapp || ''}</span></td>
              <td className="px-4 py-3">{row.layanan || '—'}<br /><span className="text-xs text-muted-foreground">{row.kode_booking}</span></td>
              <td className="px-4 py-3">{SERVICE_LABEL[String(row.status_layanan)] || 'Belum dimulai'}</td>
              <td className="px-4 py-3">{actions(row)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )

  const historyTable = history.length === 0 ? <p className="p-5 text-sm text-muted-foreground">Belum ada layanan yang selesai.</p> : (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[720px] text-left text-sm">
        <thead className="bg-muted/50 text-xs text-muted-foreground">
          <tr>{['Tanggal', 'Jam', 'Kode', 'Pelanggan', 'Layanan', 'Status'].map((label) => <th key={label} className="px-4 py-3 font-medium">{label}</th>)}</tr>
        </thead>
        <tbody className="divide-y divide-border">
          {history.map((row, index) => (
            <tr key={`${row.kode_booking}-${index}`}>
              <td className="whitespace-nowrap px-4 py-3">{dayLabel(row.tanggal_booking)}</td>
              <td className="whitespace-nowrap px-4 py-3">{hhmm(row.jam_mulai)}</td>
              <td className="px-4 py-3 font-medium">{row.kode_booking}</td>
              <td className="px-4 py-3">{row.nama_customer || '—'}</td>
              <td className="px-4 py-3">{row.layanan || '—'}</td>
              <td className="px-4 py-3"><span className="rounded-full bg-green-100 px-2.5 py-0.5 text-xs font-semibold text-green-800">Selesai</span></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )

  return (
    <div className="space-y-6">
      <header>
        <p className="text-xs font-semibold uppercase tracking-[.18em] text-primary">Ruang kerja capster</p>
        <h1 className="mt-1 text-3xl font-bold">Jadwal &amp; riwayat</h1>
        <p className="mt-2 text-sm text-muted-foreground">Booking yang ditugaskan kepada Anda, dari yang sedang berjalan sampai yang sudah selesai.</p>
      </header>
      {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
      {notice && <p role="status" className="rounded-lg bg-green-50 p-3 text-sm text-green-800">{notice}</p>}
      <section className="overflow-hidden rounded-xl border border-border bg-card">
        <div className="flex flex-wrap items-center gap-2 border-b border-border p-4" role="tablist" aria-label="Jadwal dan riwayat">
          {tabs.map(([value, label, count]) => (
            <button key={value} type="button" role="tab" aria-selected={tab === value} onClick={() => setTab(value)} className={tabClass(tab === value)}>
              {label} <span className={tab === value ? 'opacity-80' : 'text-xs'}>({count})</span>
            </button>
          ))}
        </div>
        {loading ? <p className="p-5 text-sm text-muted-foreground">Memuat data…</p>
          : tab === 'hari-ini' ? scheduleTable(todayRows, 'Tidak ada jadwal untuk hari ini.')
          : tab === 'mendatang' ? scheduleTable(upcomingRows, 'Belum ada jadwal mendatang.')
          : historyTable}
      </section>
    </div>
  )
}

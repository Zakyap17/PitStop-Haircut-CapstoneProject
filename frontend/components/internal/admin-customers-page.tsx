'use client'

// Halaman Pelanggan: daftar pelanggan dengan kategori dan total transaksi. Panah di sisi kiri nama membuka riwayat transaksi
// pelanggan itu (booking online + walk-in), 10 per halaman, dengan panah untuk pindah ke halaman riwayat berikutnya.

import { Fragment, useCallback, useEffect, useMemo, useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { internalApi } from '@/lib/internal-api'
import { btn } from '@/components/internal/button-styles'

type Customer = {
  id_customer: number
  nama_customer: string
  no_whatsapp: string
  kategori: string
  kunjungan_selesai: number
  jumlah_booking: number
  jumlah_walkin: number
  jumlah_transaksi: number
  created_at: string
}
type HistoryItem = {
  jenis: 'online' | 'walk-in'
  kode: string
  tanggal: string
  jam: string
  layanan: string
  nama_capster: string | null
  total: number | string
  dibayar: number | string
  status: string
  status_layanan: string
}
type HistoryPage = { history: HistoryItem[]; page: number; pageSize: number; total: number; hasNext: boolean }

const money = (value: unknown) => new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', maximumFractionDigits: 0 }).format(Number(value || 0))
const day = (value: string) => new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(`${String(value).slice(0, 10)}T12:00:00Z`))
const categoryClass: Record<string, string> = {
  Loyal: 'bg-amber-100 text-amber-900',
  Langganan: 'bg-blue-100 text-blue-800',
  Baru: 'bg-muted text-muted-foreground',
}
const SERVICE_LABEL: Record<string, string> = {
  'belum dimulai': 'Belum mulai',
  'layanan dimulai': 'Sedang dilayani',
  'layanan selesai': 'Selesai',
  dibatalkan: 'Dibatalkan',
  'customer terlambat': 'Customer terlambat',
}
const STATUS_LABEL: Record<string, string> = {
  menunggu_pembayaran: 'Menunggu DP',
  dikonfirmasi: 'Dikonfirmasi',
  sedang_dilayani: 'Sedang dilayani',
  selesai: 'Selesai',
  dibatalkan: 'Dibatalkan',
  tidak_hadir: 'Tidak hadir',
  'customer terlambat': 'Customer terlambat',
  lunas: 'Lunas',
  'belum lunas': 'Belum lunas',
}

function paymentText(item: HistoryItem) {
  const paid = Number(item.dibayar)
  const total = Number(item.total)
  if (item.status === 'dibatalkan') return paid > 0 ? 'DP hangus' : 'Dibatalkan'
  if (paid >= total && total > 0) return 'Lunas'
  return paid > 0 ? 'DP dibayar' : 'Belum bayar'
}

export function AdminCustomersPage() {
  const [customers, setCustomers] = useState<Customer[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const [category, setCategory] = useState('semua')

  const [openId, setOpenId] = useState<number | null>(null)
  const [page, setPage] = useState(1)
  const [history, setHistory] = useState<HistoryPage | null>(null)
  const [historyLoading, setHistoryLoading] = useState(false)
  const [historyError, setHistoryError] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const result = await internalApi<{ customers: Customer[] }>('/api/internal/customers')
      setCustomers(result.customers)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Data pelanggan gagal dimuat.')
    } finally {
      setLoading(false)
    }
  }, [])
  useEffect(() => { void load() }, [load])

  useEffect(() => {
    if (openId == null) return
    let live = true
    setHistoryLoading(true)
    setHistoryError('')
    internalApi<HistoryPage>(`/api/internal/customers/${openId}/history?page=${page}`)
      .then((result) => { if (live) setHistory(result) })
      .catch((cause) => { if (live) setHistoryError(cause instanceof Error ? cause.message : 'Riwayat gagal dimuat.') })
      .finally(() => { if (live) setHistoryLoading(false) })
    return () => { live = false }
  }, [openId, page])

  const toggle = (id: number) => {
    setHistory(null)
    setPage(1)
    setOpenId((current) => (current === id ? null : id))
  }

  const visible = useMemo(() => {
    const term = search.trim().toLowerCase()
    return customers.filter((customer) => {
      if (category !== 'semua' && customer.kategori !== category) return false
      return !term || `${customer.nama_customer} ${customer.no_whatsapp}`.toLowerCase().includes(term)
    })
  }, [customers, search, category])

  return (
    <div className="space-y-6">
      <header>
        <p className="text-xs font-semibold uppercase tracking-[.18em] text-primary">Operasional</p>
        <h1 className="mt-1 text-3xl font-bold">Pelanggan</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Total transaksi = booking online + walk-in milik pelanggan. Kategori dihitung dari kunjungan selesai: Baru (0-2), Langganan (3-9), Loyal (10 atau lebih).
          Tekan panah di kiri nama untuk melihat riwayat transaksinya.
        </p>
      </header>
      {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}

      <section className="overflow-hidden rounded-xl border border-border bg-card">
        <div className="flex flex-wrap items-center gap-2 border-b border-border p-4">
          <select aria-label="Filter kategori" value={category} onChange={(e) => setCategory(e.target.value)} className="rounded-lg border border-input bg-background px-3 py-1.5 text-sm">
            <option value="semua">Semua kategori</option>
            <option value="Loyal">Loyal</option>
            <option value="Langganan">Langganan</option>
            <option value="Baru">Baru</option>
          </select>
          <input aria-label="Cari pelanggan" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Cari nama atau nomor" className="min-w-[220px] flex-1 rounded-lg border border-input bg-background px-3 py-1.5 text-sm" />
        </div>
        {loading ? <p className="p-5 text-sm text-muted-foreground">Memuat data...</p> : visible.length === 0 ? <p className="p-5 text-sm text-muted-foreground">{customers.length ? 'Tidak ada pelanggan yang cocok.' : 'Belum ada pelanggan.'}</p> : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px] text-left text-sm">
              <thead className="bg-muted/50 text-xs text-muted-foreground">
                <tr>
                  <th className="w-12 px-3 py-3"><span className="sr-only">Riwayat</span></th>
                  {['Nama', 'WhatsApp', 'Kategori', 'Kunjungan selesai', 'Booking online', 'Walk-in', 'Total transaksi'].map((label) => <th key={label} className="px-4 py-3 font-medium">{label}</th>)}
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {visible.map((customer) => {
                  const open = openId === customer.id_customer
                  return (
                    <Fragment key={customer.id_customer}>
                      <tr className={open ? 'bg-soft/40' : undefined}>
                        <td className="px-3 py-3">
                          <button
                            type="button"
                            aria-expanded={open}
                            aria-label={`${open ? 'Tutup' : 'Buka'} riwayat transaksi ${customer.nama_customer}`}
                            onClick={() => toggle(customer.id_customer)}
                            className="grid size-8 place-items-center rounded-md border border-border bg-background transition-colors hover:bg-soft/70"
                          >
                            <ChevronRight className={`size-4 transition-transform ${open ? 'rotate-90' : ''}`} aria-hidden="true" />
                          </button>
                        </td>
                        <td className="px-4 py-3 font-medium">{customer.nama_customer}</td>
                        <td className="px-4 py-3">{customer.no_whatsapp}</td>
                        <td className="px-4 py-3"><span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${categoryClass[customer.kategori] || categoryClass.Baru}`}>{customer.kategori}</span></td>
                        <td className="px-4 py-3">{customer.kunjungan_selesai}</td>
                        <td className="px-4 py-3">{customer.jumlah_booking}</td>
                        <td className="px-4 py-3">{customer.jumlah_walkin}</td>
                        <td className="px-4 py-3 font-semibold">{customer.jumlah_transaksi}</td>
                      </tr>
                      {open && (
                        <tr>
                          <td colSpan={8} className="bg-muted/30 px-4 py-4">
                            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                              <h3 className="text-sm font-semibold">Riwayat transaksi {customer.nama_customer}</h3>
                              {history && history.total > 0 && (
                                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                                  <span>{(history.page - 1) * history.pageSize + 1}–{Math.min(history.page * history.pageSize, history.total)} dari {history.total}</span>
                                  <button type="button" aria-label="Riwayat sebelumnya" disabled={historyLoading || page <= 1} onClick={() => setPage((current) => current - 1)} className={`${btn.outline} grid size-8 place-items-center p-0`}><ChevronLeft className="size-4" aria-hidden="true" /></button>
                                  <button type="button" aria-label="Riwayat selanjutnya" disabled={historyLoading || !history.hasNext} onClick={() => setPage((current) => current + 1)} className={`${btn.outline} grid size-8 place-items-center p-0`}><ChevronRight className="size-4" aria-hidden="true" /></button>
                                </div>
                              )}
                            </div>
                            {historyError && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{historyError}</p>}
                            {!history && historyLoading ? <p className="text-sm text-muted-foreground">Memuat riwayat...</p> : history && history.history.length === 0 ? <p className="text-sm text-muted-foreground">Pelanggan ini belum punya transaksi.</p> : history && (
                              <div className={`overflow-x-auto rounded-lg border border-border bg-background ${historyLoading ? 'opacity-60' : ''}`}>
                                <table className="w-full min-w-[720px] text-left text-sm">
                                  <thead className="text-xs text-muted-foreground">
                                    <tr>{['Tanggal', 'Kode', 'Layanan / capster', 'Status layanan', 'Pembayaran'].map((label) => <th key={label} className="px-3 py-2 font-medium">{label}</th>)}</tr>
                                  </thead>
                                  <tbody className="divide-y divide-border">
                                    {history.history.map((item) => (
                                      <tr key={`${item.jenis}-${item.kode}`}>
                                        <td className="whitespace-nowrap px-3 py-2">{day(item.tanggal)}<br /><span className="text-xs text-muted-foreground">{item.jam}</span></td>
                                        <td className="px-3 py-2">
                                          <strong>{item.kode}</strong>{' '}
                                          <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${item.jenis === 'online' ? 'bg-blue-100 text-blue-800' : 'bg-amber-100 text-amber-900'}`}>{item.jenis === 'online' ? 'Online' : 'Walk-in'}</span>
                                        </td>
                                        <td className="px-3 py-2">{item.layanan || '—'}<br /><span className="text-xs text-muted-foreground">{item.nama_capster || 'Belum ditugaskan'}</span></td>
                                        <td className="px-3 py-2">{item.status === 'dibatalkan' ? 'Dibatalkan' : SERVICE_LABEL[item.status_layanan] || item.status_layanan}<br /><span className="text-xs text-muted-foreground">{STATUS_LABEL[item.status] || item.status}</span></td>
                                        <td className="px-3 py-2">{paymentText(item)}<br /><span className="text-xs text-muted-foreground">{money(item.dibayar)} / {money(item.total)}</span></td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            )}
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  )
}

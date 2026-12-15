'use client'

// Halaman gabungan Admin/Kasir: booking online dan transaksi walk-in dalam satu daftar.
// Menggantikan admin-bookings-page dan admin-transactions-page yang sebelumnya terpisah.

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { internalApi } from '@/lib/internal-api'
import { btn } from '@/components/internal/button-styles'

type Item = Record<string, any>
type Capster = { id_capster: number; nama_capster: string; status_aktif: boolean; tersedia: boolean; akun_aktif?: boolean; akun_terdaftar?: boolean }
type Order = {
  key: string
  kind: 'online' | 'walkin'
  when: number
  code: string
  customer: string
  phone: string
  services: string
  capster: string
  branch: string
  serviceStatus: string
  total: number
  paid: number
  settled: boolean
  raw: Item
}

const input = 'w-full rounded-lg border border-input bg-background px-3 py-2.5 text-sm'
const button = btn.primary
const methods = ['Tunai', 'QRIS', 'Transfer Bank']
const serviceOptions = ['belum dimulai', 'layanan dimulai', 'layanan selesai', 'dibatalkan', 'customer terlambat']
const walkinServiceOptions = ['belum dimulai', 'layanan dimulai', 'layanan selesai']
const PAID_STATUSES = ['success', 'verified', 'terverifikasi', 'berhasil', 'dibayar', 'paid', 'lunas']
const WALKIN_STATUS: Record<string, string> = { menunggu: 'belum dimulai', sedang_dilayani: 'layanan dimulai', selesai: 'layanan selesai' }
const SERVICE_LABEL: Record<string, string> = {
  'belum dimulai': 'Belum mulai',
  'layanan dimulai': 'Sedang dilayani',
  'layanan selesai': 'Selesai',
  dibatalkan: 'Dibatalkan',
  'customer terlambat': 'Customer terlambat',
}

const money = (value: unknown) => new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', maximumFractionDigits: 0 }).format(Number(value || 0))
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
const dayLabel = (value: string) => new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(`${String(value).slice(0, 10)}T12:00:00Z`))
const dateTime = (value: string) => new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value))
const isPaidStatus = (status: unknown) => PAID_STATUSES.includes(String(status || '').toLowerCase())

function fromBooking(b: Item): Order {
  const day = String(b.tanggal_booking).slice(0, 10)
  return {
    key: `b${b.id_booking}`,
    kind: 'online',
    when: Date.parse(`${day}T${String(b.jam_mulai).slice(0, 5)}:00+07:00`) || 0,
    code: b.kode_booking,
    customer: b.nama_customer,
    phone: b.no_whatsapp,
    services: b.layanan || '',
    capster: b.nama_capster || '',
    branch: b.nama_cabang || '',
    serviceStatus: b.status_booking === 'dibatalkan' ? 'dibatalkan' : b.status_layanan || 'belum dimulai',
    total: Number(b.total_harga),
    paid: Number(b.total_dibayar),
    settled: b.status_pembayaran === 'lunas',
    raw: b,
  }
}

function fromWalkin(t: Item): Order {
  return {
    key: `t${t.id_transaksi}`,
    kind: 'walkin',
    when: Date.parse(t.created_at) || 0,
    code: t.kode_transaksi,
    customer: t.nama_customer,
    phone: t.no_whatsapp,
    services: t.layanan || '',
    capster: t.nama_capster || '',
    branch: t.nama_cabang || '',
    serviceStatus: WALKIN_STATUS[String(t.status_layanan)] || 'belum dimulai',
    total: Number(t.total_tagihan),
    paid: Number(t.total_dibayar),
    settled: t.status_transaksi === 'lunas',
    raw: t,
  }
}

/** DP booking online: nominal dan apakah sudah tercatat dibayar. */
function dpInfo(b: Item) {
  const nominal = Number(b.nominal_dp || 0)
  if (nominal <= 0) return null
  const paid = (b.pembayaran || []).some((p: Item) => p.jenis === 'dp' && isPaidStatus(p.status))
  return { nominal, paid }
}

export function AdminOrdersPage() {
  const [bookings, setBookings] = useState<Item[]>([])
  const [walkins, setWalkins] = useState<Item[]>([])
  const [services, setServices] = useState<Item[]>([])
  const [capsters, setCapsters] = useState<Capster[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  // filter daftar
  const [tab, setTab] = useState<'semua' | 'online' | 'walkin'>('semua')
  const [paymentFilter, setPaymentFilter] = useState<'semua' | 'lunas' | 'belum'>('semua')
  const [search, setSearch] = useState('')

  // form walk-in
  const [showForm, setShowForm] = useState(false)
  const [customerName, setCustomerName] = useState('')
  const [whatsapp, setWhatsapp] = useState('')
  const [knownCustomer, setKnownCustomer] = useState('')
  const autoName = useRef('')
  const [capsterId, setCapsterId] = useState('')
  const [serviceIds, setServiceIds] = useState<number[]>([])
  const [payTiming, setPayTiming] = useState<'nanti' | 'sekarang'>('nanti')
  const [method, setMethod] = useState('Tunai')
  const [cashReceived, setCashReceived] = useState('')

  // dialog
  const [serviceDialog, setServiceDialog] = useState<Item | null>(null)
  const [historyDialog, setHistoryDialog] = useState<Item | null>(null)
  const [serviceStatus, setServiceStatus] = useState('')
  const [paymentDialog, setPaymentDialog] = useState<Item | null>(null)
  const [payAmount, setPayAmount] = useState('')
  const [payMethod, setPayMethod] = useState('Tunai')
  const [walkinPay, setWalkinPay] = useState<Item | null>(null)
  const [walkinMethod, setWalkinMethod] = useState('Tunai')
  const [walkinCash, setWalkinCash] = useState('')
  const [reschedule, setReschedule] = useState<Item | null>(null)
  const [newDate, setNewDate] = useState(today())
  const [newCapster, setNewCapster] = useState('')
  const [slots, setSlots] = useState<string[]>([])
  const [newTime, setNewTime] = useState('')
  const [slotsLoading, setSlotsLoading] = useState(false)

  const refresh = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const [b, t, s, c] = await Promise.all([
        internalApi<{ bookings: Item[] }>('/api/internal/bookings'),
        internalApi<{ transactions: Item[] }>('/api/internal/transactions'),
        internalApi<{ services: Item[] }>('/api/internal/services'),
        internalApi<{ capsters: Capster[] }>('/api/internal/capsters'),
      ])
      setBookings(b.bookings)
      setWalkins(t.transactions)
      setServices(s.services.filter((item) => item.status_aktif))
      setCapsters(c.capsters)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Data booking dan transaksi gagal dimuat.')
    } finally {
      setLoading(false)
    }
  }, [])
  useEffect(() => { void refresh() }, [refresh])

  const availableCapsters = useMemo(() => capsters.filter((c) => c.status_aktif && c.tersedia && c.akun_aktif && c.akun_terdaftar), [capsters])
  useEffect(() => {
    if (!capsterId && availableCapsters[0]) setCapsterId(String(availableCapsters[0].id_capster))
  }, [availableCapsters, capsterId])

  // Nomor yang pernah tercatat mengisi nama otomatis. Nama yang sudah diketik sendiri tidak ditimpa.
  useEffect(() => {
    if (whatsapp.replace(/\D/g, '').length < 9) {
      setKnownCustomer('')
      return
    }
    let live = true
    const timer = setTimeout(() => {
      internalApi<{ customer: { name: string } | null }>(`/api/internal/customers/lookup?phone=${encodeURIComponent(whatsapp)}`)
        .then(({ customer }) => {
          if (!live) return
          if (!customer) { setKnownCustomer(''); return }
          setKnownCustomer(customer.name)
          setCustomerName((current) => (current === '' || current === autoName.current ? customer.name : current))
          autoName.current = customer.name
        })
        .catch(() => { if (live) setKnownCustomer('') })
    }, 400)
    return () => { live = false; clearTimeout(timer) }
  }, [whatsapp])

  useEffect(() => {
    if (!reschedule || !newCapster || !newDate) return
    let live = true
    setSlotsLoading(true)
    setSlots([])
    setNewTime('')
    internalApi<{ slots: string[] }>(`/api/internal/bookings/${reschedule.id_booking}/available-slots?date=${newDate}&capsterId=${newCapster}`)
      .then((r) => { if (live) setSlots(r.slots) })
      .catch((cause) => { if (live) setError(cause instanceof Error ? cause.message : 'Slot kosong gagal dimuat.') })
      .finally(() => { if (live) setSlotsLoading(false) })
    return () => { live = false }
  }, [reschedule, newDate, newCapster])

  const orders = useMemo(() => [...bookings.map(fromBooking), ...walkins.map(fromWalkin)].sort((a, b) => b.when - a.when), [bookings, walkins])
  // Nama cabang hanya ditampilkan kalau daftar memuat lebih dari satu cabang (owner yang melihat semua cabang).
  const multiBranch = useMemo(() => new Set(orders.map((order) => order.branch).filter(Boolean)).size > 1, [orders])
  const visible = useMemo(() => {
    const term = search.trim().toLowerCase()
    return orders.filter((order) => {
      if (tab !== 'semua' && order.kind !== tab) return false
      if (paymentFilter === 'lunas' && !order.settled) return false
      if (paymentFilter === 'belum' && order.settled) return false
      if (!term) return true
      return [order.code, order.customer, order.phone, order.capster, order.services].some((field) => String(field || '').toLowerCase().includes(term))
    })
  }, [orders, tab, paymentFilter, search])

  const total = useMemo(() => services.filter((s) => serviceIds.includes(Number(s.id_layanan))).reduce((sum, s) => sum + Number(s.harga || 0), 0), [services, serviceIds])
  const cashChange = Math.max(0, Number(cashReceived || 0) - total)

  async function run(action: () => Promise<void>, fallback: string) {
    if (busy) return
    setBusy(true)
    setError('')
    try { await action() } catch (cause) { setError(cause instanceof Error ? cause.message : fallback) } finally { setBusy(false) }
  }
  const whatsappNote = (state: string | null | undefined) =>
    state === 'terkirim' ? ' Invoice dikirim ke WhatsApp.' : state === 'menunggu_konfigurasi' ? ' Invoice menunggu konfigurasi Fonnte.' : state === 'gagal' ? ' Pengiriman WhatsApp gagal.' : ''

  const createWalkin = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void run(async () => {
      setNotice('')
      const payNow = payTiming === 'sekarang'
      const r = await internalApi<{ transaction: { kode_transaksi: string }; whatsapp?: string | null; kembalian?: number }>('/api/internal/transactions/walk-in', {
        method: 'POST',
        body: JSON.stringify({ customerName, whatsapp, capsterId: Number(capsterId), serviceIds, payTiming, paymentMethod: payNow ? method : '', cashReceived: payNow && method === 'Tunai' ? Number(cashReceived || 0) : 0 }),
      })
      setNotice(payNow
        ? `Transaksi ${r.transaction.kode_transaksi} tersimpan dan lunas.${whatsappNote(r.whatsapp)}${r.kembalian ? ` Kembalian ${money(r.kembalian)}.` : ''}`
        : `Transaksi ${r.transaction.kode_transaksi} tersimpan, bayar setelah layanan. Tekan "Konfirmasi lunas" saat uang diterima.`)
      setCustomerName(''); setWhatsapp(''); setKnownCustomer(''); autoName.current = ''; setServiceIds([]); setCashReceived(''); setPayTiming('nanti'); setShowForm(false)
      await refresh()
    }, 'Transaksi gagal disimpan.')
  }

  const saveServiceStatus = () => {
    if (!serviceDialog || !serviceStatus) return
    void run(async () => {
      const path = serviceDialog.id_transaksi ? `transactions/${serviceDialog.id_transaksi}` : `bookings/${serviceDialog.id_booking}`
      await internalApi(`/api/internal/${path}/service-status`, { method: 'PATCH', body: JSON.stringify({ status: serviceStatus }) })
      setNotice(serviceStatus === 'dibatalkan' ? 'Booking dibatalkan. DP yang telah dibayar hangus.' : 'Status layanan berhasil diperbarui.')
      setServiceDialog(null)
      await refresh()
    }, 'Status layanan gagal diperbarui.')
  }

  const saveBookingPayment = () => {
    if (!paymentDialog) return
    void run(async () => {
      setNotice('')
      const r = await internalApi<{ status_pembayaran: string; whatsapp: string | null }>(`/api/internal/bookings/${paymentDialog.id_booking}/payments`, {
        method: 'POST',
        body: JSON.stringify({ amount: Number(payAmount), paymentMethod: payMethod }),
      })
      setNotice(r.status_pembayaran === 'lunas' ? `Booking lunas.${whatsappNote(r.whatsapp)}` : 'Pembayaran tersimpan; sisa tagihan masih ada.')
      setPaymentDialog(null)
      await refresh()
    }, 'Pembayaran gagal dicatat.')
  }

  const confirmWalkinPaid = () => {
    if (!walkinPay) return
    void run(async () => {
      setNotice('')
      const r = await internalApi<{ whatsapp: string | null; kembalian: number }>(`/api/internal/transactions/${walkinPay.id_transaksi}/pay`, {
        method: 'POST',
        body: JSON.stringify({ paymentMethod: walkinMethod, cashReceived: walkinMethod === 'Tunai' ? Number(walkinCash) : 0 }),
      })
      setNotice(`Pembayaran lunas.${whatsappNote(r.whatsapp)}${r.kembalian ? ` Kembalian ${money(r.kembalian)}.` : ''}`)
      setWalkinPay(null)
      await refresh()
    }, 'Pembayaran gagal dikonfirmasi.')
  }

  const retryInvoice = (order: Order) =>
    void run(async () => {
      const path = order.kind === 'online' ? `booking/${order.raw.id_booking}` : `transaction/${order.raw.id_transaksi}`
      const r = await internalApi<{ whatsapp: string }>(`/api/internal/invoices/${path}/whatsapp`, { method: 'POST' })
      setNotice(r.whatsapp === 'terkirim' ? 'Invoice dikirim ulang ke WhatsApp.' : r.whatsapp === 'menunggu_konfigurasi' ? 'Invoice menunggu konfigurasi token Fonnte.' : 'Pengiriman invoice gagal.')
      await refresh()
    }, 'Invoice gagal dikirim ulang.')

  const saveReschedule = () => {
    if (!reschedule || !newTime || !newCapster) return
    void run(async () => {
      await internalApi(`/api/internal/bookings/${reschedule.id_booking}/reschedule`, { method: 'POST', body: JSON.stringify({ date: newDate, time: newTime, capsterId: Number(newCapster) }) })
      setNotice('Jadwal booking berhasil diperbarui.')
      setReschedule(null)
      await refresh()
    }, 'Jadwal gagal diperbarui.')
  }

  const openBookingPayment = (b: Item) => { setPaymentDialog(b); setPayAmount(String(Math.max(0, Number(b.total_harga) - Number(b.total_dibayar)))); setPayMethod('Tunai'); setError('') }
  const openWalkinPay = (t: Item) => { setWalkinPay(t); setWalkinMethod(methods.includes(t.metode_pembayaran) ? t.metode_pembayaran : 'Tunai'); setWalkinCash(String(Math.max(Number(t.total_tagihan), Number(t.uang_diterima) || 0))); setError('') }
  const openReschedule = (b: Item) => {
    setReschedule(b)
    setNewDate(today())
    setNewCapster(String(availableCapsters.find((c) => c.id_capster === Number(b.id_capster))?.id_capster || availableCapsters[0]?.id_capster || ''))
    setError('')
  }

  const tabClass = (active: boolean) => `rounded-lg px-3 py-1.5 text-sm ${active ? 'bg-primary font-semibold text-white' : 'border border-border text-muted-foreground hover:bg-soft/70'}`

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[.18em] text-primary">Operasional</p>
          <h1 className="mt-1 text-3xl font-bold">Booking &amp; Transaksi</h1>
          <p className="mt-2 text-sm text-muted-foreground">Booking online dan transaksi walk-in dalam satu daftar: status layanan, jadwal, DP, dan pembayaran.</p>
        </div>
        <button type="button" onClick={() => setShowForm((open) => !open)} className={button}>{showForm ? 'Tutup form walk-in' : '+ Walk-in baru'}</button>
      </header>
      {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
      {notice && <p role="status" className="rounded-lg bg-green-50 p-3 text-sm text-green-800">{notice}</p>}

      {showForm && (
        <form onSubmit={createWalkin} className="grid gap-4 rounded-xl border border-border bg-card p-5 sm:grid-cols-2">
          <h2 className="font-semibold sm:col-span-2">Catat transaksi walk-in</h2>
          <label className="grid gap-1 text-sm">WhatsApp
            <input required inputMode="tel" value={whatsapp} onChange={(e) => setWhatsapp(e.target.value)} placeholder="08... atau 62..." className={input} />
            {knownCustomer && <span className="text-xs text-green-700">Pelanggan lama: {knownCustomer}. Nama terisi otomatis.</span>}
          </label>
          <label className="grid gap-1 text-sm">Nama pelanggan
            <input required value={customerName} onChange={(e) => setCustomerName(e.target.value)} className={input} />
          </label>
          <label className="grid gap-1 text-sm">Capster
            <select required value={capsterId} onChange={(e) => setCapsterId(e.target.value)} className={input}>
              <option value="">Pilih capster tersedia</option>
              {availableCapsters.map((c) => <option value={c.id_capster} key={c.id_capster}>{c.nama_capster}</option>)}
            </select>
            {!availableCapsters.length && <span className="text-xs text-amber-700">Tidak ada capster yang tersedia.</span>}
          </label>
          <fieldset className="grid gap-2 text-sm sm:col-span-2">
            <legend className="mb-1 font-medium">Waktu pembayaran</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              {([['nanti', 'Bayar setelah layanan', 'Dicatat belum lunas. Konfirmasi lunas saat layanan selesai.'], ['sekarang', 'Bayar sekarang', 'Langsung lunas dan invoice dikirim ke WhatsApp.']] as const).map(([value, label, hint]) => (
                <label key={value} className={`flex cursor-pointer items-start gap-2 rounded-lg border px-3 py-2 ${payTiming === value ? 'border-primary bg-soft/60' : 'border-border'}`}>
                  <input type="radio" name="payTiming" value={value} checked={payTiming === value} onChange={() => setPayTiming(value)} className="mt-1" />
                  <span><span className="font-medium">{label}</span><br /><span className="text-xs text-muted-foreground">{hint}</span></span>
                </label>
              ))}
            </div>
          </fieldset>
          {payTiming === 'sekarang' && (
            <label className="grid gap-1 text-sm">Metode pembayaran
              <select value={method} onChange={(e) => setMethod(e.target.value)} className={input}>{methods.map((m) => <option key={m}>{m}</option>)}</select>
            </label>
          )}
          {payTiming === 'sekarang' && method === 'Tunai' && (
            <label className="grid gap-1 text-sm">Uang diterima
              <input type="number" min="0" step="1" value={cashReceived} onChange={(e) => setCashReceived(e.target.value)} placeholder="Masukkan nominal uang" className={input} />
              <span className="text-xs text-muted-foreground">Tagihan {money(total)} | Kembalian {money(cashChange)}</span>
            </label>
          )}
          <fieldset className="sm:col-span-2">
            <legend className="mb-2 text-sm font-medium">Layanan</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              {services.map((s) => (
                <label key={s.id_layanan} className="flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2 text-sm">
                  <span className="flex items-center gap-2">
                    <input type="checkbox" checked={serviceIds.includes(Number(s.id_layanan))} onChange={(e) => setServiceIds((current) => (e.target.checked ? [...current, Number(s.id_layanan)] : current.filter((x) => x !== Number(s.id_layanan))))} />
                    {s.nama_layanan}
                  </span>
                  <span>{money(s.harga)}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4 sm:col-span-2">
            <strong>Total tagihan: {money(total)}</strong>
            <button disabled={busy || !serviceIds.length || !capsterId || !availableCapsters.some((c) => String(c.id_capster) === capsterId) || (payTiming === 'sekarang' && method === 'Tunai' && Number(cashReceived || 0) < total)} className={button}>{payTiming === 'sekarang' ? 'Simpan dan tandai lunas' : 'Simpan, bayar setelah layanan'}</button>
          </div>
        </form>
      )}

      <section className="overflow-hidden rounded-xl border border-border bg-card">
        <div className="space-y-3 border-b border-border p-4">
          <div>
            <h2 className="font-semibold">Daftar booking &amp; transaksi</h2>
            <p className="mt-1 text-xs text-muted-foreground">Booking dibatalkan tidak mengembalikan DP. Invoice dikirim lewat WhatsApp setelah pembayaran lunas.</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {([['semua', 'Semua'], ['online', 'Online'], ['walkin', 'Walk-in']] as const).map(([value, label]) => (
              <button key={value} type="button" onClick={() => setTab(value)} className={tabClass(tab === value)}>{label}</button>
            ))}
            <select aria-label="Filter pembayaran" value={paymentFilter} onChange={(e) => setPaymentFilter(e.target.value as typeof paymentFilter)} className="rounded-lg border border-input bg-background px-3 py-1.5 text-sm">
              <option value="semua">Semua pembayaran</option>
              <option value="belum">Belum lunas</option>
              <option value="lunas">Lunas</option>
            </select>
            <input aria-label="Cari" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Cari kode, nama, nomor, capster" className="min-w-[220px] flex-1 rounded-lg border border-input bg-background px-3 py-1.5 text-sm" />
          </div>
        </div>
        {loading ? <p className="p-5 text-sm text-muted-foreground">Memuat data...</p> : visible.length === 0 ? <p className="p-5 text-sm text-muted-foreground">{orders.length ? 'Tidak ada data yang cocok dengan filter.' : 'Belum ada booking atau transaksi.'}</p> : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[880px] text-left text-sm">
              <thead className="bg-muted/50 text-xs text-muted-foreground">
                <tr>{['Jadwal', 'Kode & pelanggan', 'Layanan / capster', 'Status layanan', 'Pembayaran'].map((x) => <th key={x} className="px-4 py-3 font-medium">{x}</th>)}</tr>
              </thead>
              <tbody className="divide-y divide-border">
                {visible.map((order) => {
                  const b = order.raw
                  const dp = order.kind === 'online' ? dpInfo(b) : null
                  const cancelled = order.kind === 'online' && b.status_booking === 'dibatalkan'
                  return (
                    <tr key={order.key}>
                      <td className="whitespace-nowrap px-4 py-3">
                        {order.kind === 'online' ? <>{dayLabel(b.tanggal_booking)}<br />{String(b.jam_mulai).slice(0, 5)}–{String(b.jam_selesai).slice(0, 5)}</> : <>{dateTime(b.created_at)}<br /><span className="text-xs text-muted-foreground">Langsung datang</span></>}
                      </td>
                      <td className="px-4 py-3">
                        <strong>{order.code}</strong>{' '}
                        <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${order.kind === 'online' ? 'bg-blue-100 text-blue-800' : 'bg-amber-100 text-amber-900'}`}>{order.kind === 'online' ? 'Online' : 'Walk-in'}</span>
                        <br />{order.customer}<br /><span className="text-xs text-muted-foreground">{order.phone}</span>
                      </td>
                      <td className="px-4 py-3">{order.services || '—'}<br /><span className="text-xs text-muted-foreground">{order.capster || 'Belum ditugaskan'}{multiBranch && order.branch ? ` · ${order.branch}` : ''}</span></td>
                      <td className="px-4 py-3">
                        {SERVICE_LABEL[order.serviceStatus] || order.serviceStatus}
                        {!cancelled && (
                          <div className="mt-2 flex flex-wrap gap-2">
                            <button onClick={() => { setServiceDialog(b); setServiceStatus(order.serviceStatus); setError('') }} className={btn.outline}>Ubah status</button>
                            {order.kind === 'online' && order.serviceStatus === 'customer terlambat' && <button onClick={() => openReschedule(b)} className={btn.outline}>Atur jadwal baru</button>}
                          </div>
                        )}
                      </td>
                      <td className="min-w-[200px] px-4 py-3">
                        {order.settled ? 'Lunas' : dp?.paid ? 'DP dibayar' : cancelled ? 'Dibatalkan' : 'Belum lunas'}
                        <br /><span className="text-xs text-muted-foreground">{money(order.paid)} / {money(order.total)}</span>
                        {dp?.paid && !order.settled && !cancelled && <><br /><span className="text-xs text-muted-foreground">Sisa {money(Math.max(0, order.total - order.paid))}</span></>}
                        {dp && <><br /><span className={`text-xs ${dp.paid ? 'text-green-700' : 'text-amber-700'}`}>DP {money(dp.nominal)}: {dp.paid ? 'sudah dibayar' : cancelled ? 'hangus / tidak dibayar' : 'menunggu'}</span></>}
                        {cancelled && dp?.paid && <><br /><span className="text-xs text-red-700">DP hangus</span></>}
                        <div className="mt-2 flex flex-wrap gap-2">
                          {order.kind === 'online'
                            ? <button onClick={() => openBookingPayment(b)} className={!order.settled && !cancelled ? btn.action : btn.outline}>{!order.settled && !cancelled ? 'Catat pembayaran' : 'Riwayat pembayaran'}</button>
                            : <>
                                <button onClick={() => setHistoryDialog(b)} className={btn.outline}>Riwayat pembayaran</button>
                                {!order.settled && <button onClick={() => openWalkinPay(b)} className={btn.action}>Konfirmasi lunas</button>}
                              </>}
                          {order.settled && order.raw.status_notifikasi !== 'terkirim' && <button disabled={busy} onClick={() => retryInvoice(order)} className={btn.outline}>Kirim invoice WA</button>}
                        </div>
                        {order.settled && order.raw.status_notifikasi === 'terkirim' && <span className="mt-1 block text-xs text-green-700">Invoice WA terkirim</span>}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {serviceDialog && (
        <div className="fixed inset-0 z-[90] grid place-items-center bg-black/50 p-4">
          <section role="dialog" aria-modal="true" className="w-full max-w-md space-y-4 rounded-2xl bg-background p-5 shadow-xl">
            <h2 className="text-lg font-semibold">Status layanan | {serviceDialog.kode_booking || serviceDialog.kode_transaksi}</h2>
            <label className="grid gap-1 text-sm">Pilih status
              <select value={serviceStatus} onChange={(e) => setServiceStatus(e.target.value)} className={input}>{(serviceDialog.id_transaksi ? walkinServiceOptions : serviceOptions).map((s) => <option value={s} key={s}>{SERVICE_LABEL[s]}</option>)}</select>
            </label>
            {serviceDialog.id_transaksi && <p className="text-xs text-muted-foreground">Status walk-in hanya bisa maju: belum mulai, sedang dilayani, lalu selesai.</p>}
            {serviceStatus === 'dibatalkan' && <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">Pembatalan membuat DP hangus dan slot jadwal dibuka kembali.</p>}
            {serviceStatus === 'customer terlambat' && <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">Slot lama akan dibuka. Setelah disimpan, gunakan &quot;Atur jadwal baru&quot; untuk memilih tanggal, capster, dan jam yang kosong.</p>}
            {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
            <div className="flex justify-end gap-2">
              <button onClick={() => setServiceDialog(null)} className="rounded-lg border border-border px-3 py-2 text-sm">Batal</button>
              <button disabled={busy} onClick={saveServiceStatus} className={button}>Simpan status</button>
            </div>
          </section>
        </div>
      )}

      {paymentDialog && (
        <div className="fixed inset-0 z-[90] grid place-items-center bg-black/50 p-4">
          <section role="dialog" aria-modal="true" className="w-full max-w-md space-y-4 rounded-2xl bg-background p-5 shadow-xl">
            <h2 className="text-lg font-semibold">Pembayaran | {paymentDialog.kode_booking}</h2>
            <p className="text-sm">Status saat ini: <strong>{paymentDialog.status_pembayaran === 'lunas' ? 'Lunas' : 'Belum lunas'}</strong><br />Sisa tagihan: {money(Number(paymentDialog.total_harga) - Number(paymentDialog.total_dibayar))}</p>
            {paymentDialog.status_booking === 'dibatalkan' && <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">Booking dibatalkan. DP yang sudah diterima hangus.</p>}
            <div className="rounded-lg bg-muted/40 p-3">
              <p className="mb-2 text-sm font-medium">Riwayat pembayaran</p>
              {paymentDialog.pembayaran?.length
                ? paymentDialog.pembayaran.map((p: Item) => (
                    <p key={p.id} className="flex justify-between gap-2 text-xs">
                      <span>{p.jenis} · {p.metode} · {p.status} · {p.waktu ? dayLabel(String(p.waktu).slice(0, 10)) : 'Belum ada waktu'}</span>
                      <strong>{money(p.nominal)}</strong>
                    </p>
                  ))
                : <p className="text-xs text-muted-foreground">Belum ada pembayaran tercatat.</p>}
            </div>
            {paymentDialog.status_pembayaran !== 'lunas' && paymentDialog.status_booking !== 'dibatalkan' && (
              <>
                <label className="grid gap-1 text-sm">Nominal diterima
                  <input type="number" min="1" max={Number(paymentDialog.total_harga) - Number(paymentDialog.total_dibayar)} value={payAmount} onChange={(e) => setPayAmount(e.target.value)} className={input} />
                </label>
                <label className="grid gap-1 text-sm">Metode pembayaran
                  <select value={payMethod} onChange={(e) => setPayMethod(e.target.value)} className={input}>{methods.map((m) => <option key={m}>{m}</option>)}</select>
                </label>
              </>
            )}
            {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
            <div className="flex justify-end gap-2">
              <button onClick={() => setPaymentDialog(null)} className="rounded-lg border border-border px-3 py-2 text-sm">Tutup</button>
              {paymentDialog.status_pembayaran !== 'lunas' && paymentDialog.status_booking !== 'dibatalkan' && (
                <button disabled={busy || !payAmount || Number(payAmount) <= 0} onClick={saveBookingPayment} className={button}>Catat pembayaran</button>
              )}
            </div>
          </section>
        </div>
      )}

      {historyDialog && (
        <div className="fixed inset-0 z-[90] grid place-items-center bg-black/50 p-4">
          <section role="dialog" aria-modal="true" className="w-full max-w-md space-y-4 rounded-2xl bg-background p-5 shadow-xl">
            <h2 className="text-lg font-semibold">Pembayaran | {historyDialog.kode_transaksi}</h2>
            <p className="text-sm">Status saat ini: <strong>{historyDialog.status_transaksi === 'lunas' ? 'Lunas' : 'Belum lunas'}</strong><br />Tagihan {money(historyDialog.total_tagihan)}{historyDialog.status_transaksi !== 'lunas' && ' | dibayar setelah layanan'}</p>
            <div className="rounded-lg bg-muted/40 p-3">
              <p className="mb-2 text-sm font-medium">Riwayat pembayaran</p>
              {historyDialog.pembayaran?.length
                ? historyDialog.pembayaran.map((p: Item) => (
                    <p key={p.id} className="flex justify-between gap-2 text-xs">
                      <span>{p.jenis} · {p.metode || 'Metode belum dipilih'} · {p.status} · {p.waktu ? dateTime(p.waktu) : 'Belum ada waktu'}</span>
                      <strong>{money(p.nominal)}</strong>
                    </p>
                  ))
                : <p className="text-xs text-muted-foreground">Belum ada pembayaran tercatat. Transaksi walk-in dibayar sekali saat dikonfirmasi lunas.</p>}
              {Number(historyDialog.kembalian) > 0 && <p className="mt-2 text-xs text-muted-foreground">Uang diterima {money(historyDialog.uang_diterima)} · kembalian {money(historyDialog.kembalian)}</p>}
            </div>
            <div className="flex justify-end gap-2">
              <button onClick={() => setHistoryDialog(null)} className="rounded-lg border border-border px-3 py-2 text-sm">Tutup</button>
              {historyDialog.status_transaksi !== 'lunas' && <button onClick={() => { const t = historyDialog; setHistoryDialog(null); openWalkinPay(t) }} className={button}>Konfirmasi lunas</button>}
            </div>
          </section>
        </div>
      )}

      {walkinPay && (
        <div className="fixed inset-0 z-[90] grid place-items-center bg-black/50 p-4">
          <section role="dialog" aria-modal="true" className="w-full max-w-md space-y-4 rounded-2xl bg-background p-5 shadow-xl">
            <h2 className="text-lg font-semibold">Konfirmasi lunas | {walkinPay.kode_transaksi}</h2>
            <p className="text-sm">Tagihan {money(walkinPay.total_tagihan)} | Status saat ini <strong>Belum</strong>.</p>
            <label className="grid gap-1 text-sm">Metode
              <select value={walkinMethod} onChange={(e) => setWalkinMethod(e.target.value)} className={input}>{methods.map((m) => <option key={m}>{m}</option>)}</select>
            </label>
            {walkinMethod === 'Tunai' && (
              <label className="grid gap-1 text-sm">Uang diterima
                <input type="number" min={Number(walkinPay.total_tagihan)} value={walkinCash} onChange={(e) => setWalkinCash(e.target.value)} className={input} />
                <span className="text-xs text-muted-foreground">Kembalian: {money(Math.max(0, Number(walkinCash || 0) - Number(walkinPay.total_tagihan)))}</span>
              </label>
            )}
            {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
            <div className="flex justify-end gap-2">
              <button onClick={() => setWalkinPay(null)} className="rounded-lg border border-border px-3 py-2 text-sm">Batal</button>
              <button disabled={busy || (walkinMethod === 'Tunai' && Number(walkinCash) < Number(walkinPay.total_tagihan))} onClick={confirmWalkinPaid} className={button}>Konfirmasi lunas</button>
            </div>
          </section>
        </div>
      )}

      {reschedule && (
        <div className="fixed inset-0 z-[90] grid place-items-center bg-black/50 p-4">
          <section role="dialog" aria-modal="true" className="max-h-[90vh] w-full max-w-lg space-y-4 overflow-y-auto rounded-2xl bg-background p-5 shadow-xl">
            <h2 className="text-lg font-semibold">Atur jadwal baru | {reschedule.kode_booking}</h2>
            <p className="text-sm text-muted-foreground">Slot booking lama sudah kosong. Pilih jadwal kosong untuk durasi layanan yang sama.</p>
            <label className="grid gap-1 text-sm">Tanggal
              <input type="date" min={today()} value={newDate} onChange={(e) => setNewDate(e.target.value)} className={input} />
            </label>
            <label className="grid gap-1 text-sm">Capster
              <select value={newCapster} onChange={(e) => setNewCapster(e.target.value)} className={input}>
                {capsters.filter((c) => c.status_aktif && c.tersedia && c.akun_aktif).map((c) => <option key={c.id_capster} value={c.id_capster}>{c.nama_capster}</option>)}
              </select>
            </label>
            <div>
              <p className="mb-2 text-sm font-medium">Slot kosong</p>
              {slotsLoading ? <p className="text-sm text-muted-foreground">Memeriksa jadwal...</p> : slots.length ? (
                <div className="grid grid-cols-4 gap-2">
                  {slots.map((s) => <button key={s} onClick={() => setNewTime(s)} className={`rounded-lg border px-3 py-2 text-sm ${newTime === s ? 'border-primary bg-primary text-white' : 'border-border'}`}>{s}</button>)}
                </div>
              ) : <p className="rounded-lg bg-muted p-3 text-sm text-muted-foreground">Tidak ada jadwal kosong untuk tanggal dan capster yang dipilih.</p>}
            </div>
            {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
            <div className="flex justify-end gap-2">
              <button onClick={() => setReschedule(null)} className="rounded-lg border border-border px-3 py-2 text-sm">Batal</button>
              <button disabled={busy || slotsLoading || !newTime} onClick={saveReschedule} className={button}>Simpan jadwal</button>
            </div>
          </section>
        </div>
      )}
    </div>
  )
}

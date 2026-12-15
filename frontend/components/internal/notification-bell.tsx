'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { AlertTriangle, Bell, CalendarClock, CalendarX2, CheckCheck, CircleDollarSign, Ticket, type LucideIcon } from 'lucide-react'
import { internalApi, type InternalUser } from '@/lib/internal-api'

type Notice = {
  id: number | string
  jenis: 'booking_baru' | 'dp_dibayar' | 'booking_dibatalkan' | 'jadwal_diubah' | 'customer_terlambat' | string
  judul: string
  isi: string
  kode: string | null
  nama_cabang: string | null
  dibuat_at: string
  dibaca: boolean
}

const POLL_MS = 30_000
const KIND: Record<string, { icon: LucideIcon; tone: string }> = {
  booking_baru: { icon: Ticket, tone: 'bg-blue-100 text-blue-700' },
  dp_dibayar: { icon: CircleDollarSign, tone: 'bg-green-100 text-green-700' },
  booking_dibatalkan: { icon: CalendarX2, tone: 'bg-red-100 text-red-700' },
  jadwal_diubah: { icon: CalendarClock, tone: 'bg-amber-100 text-amber-800' },
  customer_terlambat: { icon: AlertTriangle, tone: 'bg-orange-100 text-orange-800' },
}

/** "baru saja", "5 menit lalu", "2 jam lalu", atau tanggal untuk yang lebih lama. */
function ago(iso: string, now = Date.now()) {
  const minutes = Math.max(0, Math.round((now - new Date(iso).getTime()) / 60_000))
  if (minutes < 1) return 'baru saja'
  if (minutes < 60) return `${minutes} menit lalu`
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)} jam lalu`
  return new Date(iso).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', timeZone: 'Asia/Jakarta' })
}

/**
 * Lonceng notifikasi di header web internal untuk admin dan owner: angka belum dibaca, daftar kejadian booking terbaru
 * (booking baru, DP dibayar, batal, ubah jadwal, customer terlambat), dan tombol tandai dibaca. Diperbarui tiap 30 detik
 * selama tab terlihat, dan langsung saat dibuka.
 */
export function NotificationBell({ user }: { user: InternalUser }) {
  const [notices, setNotices] = useState<Notice[]>([])
  const [unread, setUnread] = useState(0)
  const [open, setOpen] = useState(false)
  const [failed, setFailed] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const enabled = user.role !== 'capster'

  const load = useCallback(async () => {
    try {
      const result = await internalApi<{ notifications: Notice[]; unread: number }>('/api/internal/notifications')
      setNotices(result.notifications)
      setUnread(result.unread)
      setFailed(false)
    } catch {
      setFailed(true)
    }
  }, [])

  useEffect(() => {
    if (!enabled) return
    void load()
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load()
    }, POLL_MS)
    return () => window.clearInterval(timer)
  }, [enabled, load])

  // Tutup dengan klik di luar atau tombol Escape.
  useEffect(() => {
    if (!open) return
    const onDown = (event: MouseEvent) => {
      if (root.current && !root.current.contains(event.target as Node)) setOpen(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  if (!enabled) return null

  async function markRead(body: { ids: (number | string)[] } | { all: true }) {
    try {
      const result = await internalApi<{ unread: number }>('/api/internal/notifications/read', { method: 'POST', body: JSON.stringify(body) })
      setUnread(result.unread)
      setNotices((current) => current.map((item) => ('all' in body || body.ids.includes(item.id) ? { ...item, dibaca: true } : item)))
    } catch {
      /* gagal menandai: daftar dimuat ulang di putaran berikutnya */
    }
  }

  const label = unread > 0 ? `Notifikasi, ${unread} belum dibaca` : 'Notifikasi'

  return (
    <div ref={root} className="relative">
      <button
        type="button"
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          setOpen((value) => !value)
          if (!open) void load()
        }}
        className="relative rounded-full border border-border p-2 hover:bg-soft"
      >
        <Bell className="size-4" aria-hidden="true" />
        {unread > 0 && (
          <span aria-hidden="true" className="absolute -top-1.5 -right-1.5 flex min-w-5 items-center justify-center rounded-full bg-red-600 px-1 text-[10px] leading-5 font-semibold text-white">
            {unread > 9 ? '9+' : unread}
          </span>
        )}
      </button>

      {open && (
        <section role="dialog" aria-label="Notifikasi" className="fixed top-14 right-2 left-2 z-[70] max-h-[75vh] overflow-hidden rounded-2xl border border-border bg-background shadow-2xl sm:absolute sm:top-full sm:right-0 sm:left-auto sm:mt-2 sm:w-[380px]">
          <header className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
            <h2 className="text-sm font-semibold">Notifikasi{unread > 0 && <span className="ml-2 text-xs font-normal text-muted-foreground">{unread} belum dibaca</span>}</h2>
            <button type="button" disabled={unread === 0} onClick={() => void markRead({ all: true })} className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-medium text-primary hover:bg-soft disabled:text-muted-foreground disabled:hover:bg-transparent">
              <CheckCheck className="size-3.5" aria-hidden="true" />
              Tandai semua dibaca
            </button>
          </header>

          <div className="max-h-[calc(75vh-52px)] overflow-y-auto">
            {failed && notices.length === 0 ? (
              <p role="alert" className="p-5 text-sm text-muted-foreground">Notifikasi gagal dimuat. Coba lagi sebentar lagi.</p>
            ) : notices.length === 0 ? (
              <p className="p-5 text-sm text-muted-foreground">Belum ada notifikasi dalam 7 hari terakhir.</p>
            ) : (
              <ul className="divide-y divide-border">
                {notices.map((item) => {
                  const kind = KIND[item.jenis] ?? KIND.booking_baru
                  const Icon = kind.icon
                  return (
                    <li key={String(item.id)} className={item.dibaca ? '' : 'bg-blue-50/60'}>
                      <Link href="/admin/bookings" onClick={() => { setOpen(false); if (!item.dibaca) void markRead({ ids: [item.id] }) }} className="flex gap-3 px-4 py-3 hover:bg-soft">
                        <span aria-hidden="true" className={`mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full ${kind.tone}`}>
                          <Icon className="size-4" />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="flex items-start justify-between gap-2">
                            <span className={`text-sm ${item.dibaca ? 'font-medium' : 'font-semibold'}`}>{item.judul}</span>
                            {!item.dibaca && <span className="mt-1.5 size-2 shrink-0 rounded-full bg-primary" aria-label="Belum dibaca" />}
                          </span>
                          <span className="mt-0.5 block text-xs leading-relaxed whitespace-pre-line text-muted-foreground">{item.isi}</span>
                          <span className="mt-1 block text-[11px] text-muted-foreground">{ago(item.dibuat_at)}</span>
                        </span>
                      </Link>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
        </section>
      )}
    </div>
  )
}

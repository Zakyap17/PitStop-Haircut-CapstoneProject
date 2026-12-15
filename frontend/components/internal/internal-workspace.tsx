'use client'

import Image from 'next/image'
import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { Menu, X } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { internalApi, type InternalUser } from '@/lib/internal-api'
import { BranchFilter } from '@/components/internal/branch-filter'
import { NotificationBell } from '@/components/internal/notification-bell'

const roleNames = { owner: 'Owner', admin: 'Admin / Kasir', capster: 'Capster' }
const navByRole = {
  admin: [
    ['Dashboard', '/admin'], ['Atur Capster', '/admin/capsters'], ['Booking & Transaksi', '/admin/bookings'],
    ['Pelanggan', '/admin/customers'], ['Layanan', '/admin/services'],
  ],
  owner: [
    ['Dashboard', '/owner'], ['Laporan', '/owner/reports'], ['Pengguna', '/owner/staff'], ['Layanan', '/owner/services'],
    ['Pengeluaran', '/owner/expenses'], ['Cabang', '/owner/branches'], ['Galeri', '/owner/gallery'], ['Pengaturan DP', '/owner/dp-settings'], ['Jejak Audit', '/owner/audit'],
    ['Atur Capster', '/admin/capsters'], ['Booking & Transaksi', '/admin/bookings'], ['Pelanggan', '/admin/customers'],
  ],
  capster: [
    ['Dashboard', '/capster'], ['Jadwal & Riwayat', '/capster/schedule'], ['Pendapatan Saya', '/capster/earnings'], ['Profil Saya', '/capster/profile'],
  ],
} satisfies Record<InternalUser['role'], string[][]>

export function InternalWorkspace({ children, allowed }: { children: ReactNode; allowed: InternalUser['role'][] }) {
  const router = useRouter()
  const pathname = usePathname()
  const [user, setUser] = useState<InternalUser | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    internalApi<{ user: InternalUser }>('/api/internal/auth/me')
      .then(({ user: current }) => {
        if (!active) return
        setUser(current)
        if (!allowed.includes(current.role)) router.replace(current.role === 'owner' ? '/owner' : current.role === 'capster' ? '/capster' : '/admin')
      })
      .catch(() => { if (active) router.replace('/internal/login') })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [allowed, router])

  async function logout() {
    try { await internalApi('/api/internal/auth/logout', { method: 'POST' }) } catch (cause) { setError(cause instanceof Error ? cause.message : 'Logout gagal.') }
    router.replace('/internal/login')
  }

  // Menu samping: di layar kecil berupa panel geser (tombol hamburger), di layar lebar bisa disembunyikan/ditampilkan.
  const [menuOpen, setMenuOpen] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  useEffect(() => { setCollapsed(window.localStorage.getItem('pitstop-menu-collapsed') === '1') }, [])
  useEffect(() => { setMenuOpen(false) }, [pathname])
  useEffect(() => {
    if (!menuOpen) return
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setMenuOpen(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [menuOpen])
  function toggleMenu() {
    if (window.matchMedia('(min-width: 1024px)').matches) {
      setCollapsed((current) => { window.localStorage.setItem('pitstop-menu-collapsed', current ? '0' : '1'); return !current })
    } else setMenuOpen((current) => !current)
  }

  if (loading || !user || !allowed.includes(user.role)) return <div className="admin-theme flex min-h-svh items-center justify-center p-6 text-sm text-muted-foreground">Memuat ruang kerja…</div>
  const nav = navByRole[user.role]
  const home = user.role === 'capster' ? '/capster' : user.role === 'owner' ? '/owner' : '/admin'
  return (
    <div className="admin-theme min-h-svh">
      {menuOpen && <button type="button" aria-label="Tutup menu" onClick={() => setMenuOpen(false)} className="fixed inset-0 z-40 bg-black/50 lg:hidden" />}
      <aside
        id="menu-internal"
        className={`fixed inset-y-0 left-0 z-50 flex h-svh w-64 flex-col overflow-hidden border-r border-border bg-card p-5 transition-transform duration-200 ${menuOpen ? 'translate-x-0' : '-translate-x-full'} ${collapsed ? 'lg:-translate-x-full' : 'lg:translate-x-0'}`}
      >
        <div className="mb-7 flex items-center justify-between gap-2">
          <Link href={home} className="flex items-center gap-3">
            <Image src="/images/brand/logo-mark.png" alt="" width={40} height={40} className="size-10 shrink-0 rounded-full" />
            <span><strong className="block tracking-[.18em]">PITSTOP</strong><small className="text-muted-foreground">INTERNAL SYSTEM</small></span>
          </Link>
          <button type="button" aria-label="Tutup menu" onClick={() => setMenuOpen(false)} className="rounded-md p-1.5 text-muted-foreground hover:bg-soft lg:hidden"><X className="size-5" aria-hidden="true" /></button>
        </div>
        <nav aria-label="Menu internal" className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto">
          {nav.map(([label, href]) => <Link key={href} href={href} className={`rounded-lg px-3 py-2.5 text-sm ${pathname === href ? 'bg-soft font-semibold text-primary' : 'text-muted-foreground hover:bg-soft/70'}`}>{label}</Link>)}
        </nav>
        <div className="mt-auto border-t border-border pt-4">
          <p className="text-sm font-semibold">{user.name}</p><p className="mb-3 text-xs text-muted-foreground">{roleNames[user.role]}</p>
          <button onClick={logout} className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm font-semibold text-foreground transition-colors hover:bg-soft/70">Keluar</button>
        </div>
      </aside>
      <div className={`min-w-0 transition-[margin] duration-200 ${collapsed ? 'lg:ml-0' : 'lg:ml-64'}`}>
        <header className="sticky top-0 z-30 flex items-center justify-between gap-3 border-b border-border bg-card px-4 py-3 sm:px-7">
          <div className="flex min-w-0 items-center gap-3">
            <button type="button" onClick={toggleMenu} aria-label="Buka atau tutup menu" aria-controls="menu-internal" aria-expanded={menuOpen || !collapsed} className="rounded-md border border-border p-2 hover:bg-soft"><Menu className="size-5" aria-hidden="true" /></button>
            <strong className="flex min-w-0 items-center gap-2 truncate text-sm"><Image src="/images/brand/logo-mark.png" alt="" width={28} height={28} className="size-7 shrink-0 rounded-full" /><span className="truncate">PitStop · {roleNames[user.role]}</span></strong>
          </div>
          <div className="flex shrink-0 items-center gap-3">
            <BranchFilter user={user} />
            <NotificationBell user={user} />
            <p className="hidden truncate text-sm text-muted-foreground sm:block">{user.name}</p>
          </div>
        </header>
        {error && <p role="alert" className="mx-4 mt-4 text-sm text-destructive">{error}</p>}
        <main className="mx-auto flex w-full max-w-[1440px] flex-col gap-6 p-4 sm:p-7">{children}</main>
      </div>
    </div>
  )
}

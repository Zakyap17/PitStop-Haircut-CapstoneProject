// Kosong = alamat web ini sendiri: Next meneruskan /api ke backend (lihat rewrites di next.config.mjs), jadi cookie login berlaku
// satu asal dan tidak perlu CORS. Isi NEXT_PUBLIC_API_URL hanya kalau backend internal dijalankan di alamat lain.
export const INTERNAL_API_URL = process.env.NEXT_PUBLIC_API_URL ?? ''

/**
 * Filter cabang milik owner (disimpan di browser). "all" = semua cabang. Setiap permintaan GET ke /api/internal otomatis membawa
 * ?cabang=<id> kalau owner memilih satu cabang, jadi semua halaman (dashboard, booking, laporan, pengeluaran) ikut tersaring tanpa
 * perlu diubah satu per satu. Admin tidak terpengaruh: server selalu memakai cabang akunnya sendiri.
 */
const BRANCH_FILTER_KEY = 'pitstop-cabang'
export function getBranchFilter(): string {
  if (typeof window === 'undefined') return 'all'
  try { return window.localStorage.getItem(BRANCH_FILTER_KEY) || 'all' } catch { return 'all' }
}
export function setBranchFilter(value: string) {
  try { window.localStorage.setItem(BRANCH_FILTER_KEY, value) } catch { /* penyimpanan dimatikan: filter dilewati */ }
}
function withBranch(path: string, init: RequestInit) {
  const method = (init.method || 'GET').toUpperCase()
  const filter = getBranchFilter()
  if (method !== 'GET' || filter === 'all' || !/^\d+$/.test(filter) || /[?&]cabang=/.test(path)) return path
  return `${path}${path.includes('?') ? '&' : '?'}cabang=${filter}`
}

export async function internalApi<T = unknown>(path: string, init: RequestInit = {}): Promise<T> {
  path = withBranch(path, init)
  const headers = new Headers(init.headers)
  if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json')
  const response = await fetch(`${INTERNAL_API_URL}${path}`, {
    ...init,
    credentials: 'include',
    cache: 'no-store',
    headers,
  })
  const payload = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(payload.error || `Permintaan gagal (${response.status}).`)
  return payload as T
}

/** Mengunduh berkas (mis. Excel) dari backend internal dan membukanya sebagai unduhan browser. Ikut filter cabang seperti permintaan GET lain. */
export async function internalDownload(path: string, fallbackName: string): Promise<void> {
  const response = await fetch(`${INTERNAL_API_URL}${withBranch(path, {})}`, { credentials: 'include', cache: 'no-store' })
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}))
    throw new Error(payload.error || `Unduhan gagal (${response.status}).`)
  }
  const name = /filename="?([^";]+)"?/.exec(response.headers.get('Content-Disposition') || '')?.[1] || fallbackName
  const url = URL.createObjectURL(await response.blob())
  const link = document.createElement('a')
  link.href = url
  link.download = name
  document.body.appendChild(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}

export type InternalUser = {
  id: number; name: string; email: string; role: 'owner' | 'admin' | 'capster'; capsterId?: number | null
  /** Cabang tempat admin bertugas; owner tidak terikat cabang (null). */
  branchId?: number | null; branchName?: string | null
}
export type Branch = { id_cabang: number | string; nama_cabang: string; alamat: string | null; no_kontak: string | null; no_wa_notifikasi?: string | null; status_aktif: boolean; jumlah_capster: number; jumlah_admin: number }

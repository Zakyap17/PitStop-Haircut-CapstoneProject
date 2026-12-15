'use client'

import { useEffect, useState } from 'react'
import { Store } from 'lucide-react'
import { getBranchFilter, internalApi, setBranchFilter, type Branch, type InternalUser } from '@/lib/internal-api'

/**
 * Pilihan cabang di header. Owner memilih "Semua cabang" atau satu cabang (memengaruhi semua halaman lewat internalApi);
 * admin hanya melihat nama cabangnya. Tidak tampil kalau toko baru punya satu cabang.
 */
export function BranchFilter({ user }: { user: InternalUser }) {
  const [branches, setBranches] = useState<Branch[]>([])
  const [value, setValue] = useState('all')

  useEffect(() => {
    if (user.role === 'capster') return
    setValue(getBranchFilter())
    internalApi<{ branches: Branch[] }>('/api/internal/branches')
      .then((result) => setBranches(result.branches))
      .catch(() => setBranches([]))
  }, [user.role])

  if (user.role === 'capster') return null
  const active = branches.filter((branch) => branch.status_aktif)

  if (user.role === 'admin') {
    if (!user.branchName || active.length < 2) return null
    return <span className="inline-flex items-center gap-1.5 rounded-full border border-border px-3 py-1.5 text-xs font-medium"><Store className="size-3.5" aria-hidden="true" />{user.branchName}</span>
  }

  if (active.length < 2) return null
  // Cabang yang dipilih tapi sudah dinonaktifkan/dihapus kembali ke "Semua cabang".
  const selected = value === 'all' || active.some((branch) => String(branch.id_cabang) === value) ? value : 'all'
  return (
    <label className="inline-flex items-center gap-1.5 text-xs font-medium">
      <Store className="size-4 text-muted-foreground" aria-hidden="true" />
      <span className="sr-only">Cabang</span>
      <select
        value={selected}
        onChange={(event) => {
          setBranchFilter(event.target.value)
          setValue(event.target.value)
          // Muat ulang supaya semua data di halaman memakai cabang yang baru.
          window.location.reload()
        }}
        className="max-w-[10rem] rounded-lg border border-input bg-background px-2.5 py-1.5 text-xs outline-none focus:ring-2 focus:ring-primary/30"
      >
        <option value="all">Semua cabang</option>
        {active.map((branch) => <option key={String(branch.id_cabang)} value={String(branch.id_cabang)}>{branch.nama_cabang}</option>)}
      </select>
    </label>
  )
}

'use client'

import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { Bell, MapPin, Pencil, Phone, Plus, Users, X } from 'lucide-react'
import { internalApi, type Branch } from '@/lib/internal-api'

const input = 'w-full rounded-lg border border-input bg-background px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-primary/30'
const primary = 'inline-flex items-center justify-center gap-2 rounded-lg bg-primary px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-60'

function Modal({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/50 p-4" onMouseDown={(event) => { if (event.target === event.currentTarget) close() }}>
      <section role="dialog" aria-modal="true" aria-label={title} className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-2xl bg-background shadow-2xl">
        <div className="flex items-start justify-between border-b border-border p-5">
          <h2 className="text-lg font-semibold">{title}</h2>
          <button aria-label="Tutup" onClick={close} className="rounded-lg p-2 hover:bg-muted"><X size={18} /></button>
        </div>
        {children}
      </section>
    </div>
  )
}

/** Owner menambah dan mengelola cabang: nama, alamat, kontak, dan aktif/nonaktif. Cabang tidak dihapus supaya riwayatnya tetap utuh. */
export function BranchesManagement() {
  const [branches, setBranches] = useState<Branch[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [dialog, setDialog] = useState<'create' | 'edit' | null>(null)
  const [selected, setSelected] = useState<Branch | null>(null)

  const refresh = useCallback(async () => {
    setLoading(true); setError('')
    try { setBranches((await internalApi<{ branches: Branch[] }>('/api/internal/branches')).branches) }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Daftar cabang gagal dimuat.') }
    finally { setLoading(false) }
  }, [])
  useEffect(() => { void refresh() }, [refresh])

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    setBusy(true); setError('')
    const form = new FormData(event.currentTarget)
    const editing = dialog === 'edit'
    const body = {
      name: String(form.get('name') || '').trim(),
      address: String(form.get('address') || '').trim(),
      phone: String(form.get('phone') || '').trim(),
      whatsapp: String(form.get('whatsapp') || '').trim(),
      active: editing ? form.get('active') === 'on' : true,
    }
    try {
      await internalApi(editing ? `/api/internal/branches/${selected?.id_cabang}` : '/api/internal/branches', { method: editing ? 'PATCH' : 'POST', body: JSON.stringify(body) })
      setNotice(editing ? 'Cabang berhasil diperbarui.' : 'Cabang baru berhasil ditambahkan. Atur capster dan admin-nya lewat menu Pengguna.')
      setDialog(null); setSelected(null)
      await refresh()
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Cabang gagal disimpan.') }
    finally { setBusy(false) }
  }

  const activeCount = branches.filter((branch) => branch.status_aktif).length

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold">Daftar cabang</h2>
          <p className="mt-1 text-sm text-muted-foreground">Tiap capster dan admin bertugas di satu cabang. Layanan dan harga sama untuk semua cabang.</p>
        </div>
        <button className={primary} onClick={() => { setSelected(null); setError(''); setDialog('create') }}><Plus size={17} />Tambah cabang</button>
      </header>
      {error && !dialog && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
      {notice && <p role="status" className="rounded-lg bg-green-50 p-3 text-sm text-green-800">{notice}</p>}

      <section className="overflow-hidden rounded-xl border border-border bg-card">
        {loading ? <p className="p-5 text-sm text-muted-foreground">Memuat cabang…</p> : branches.length === 0 ? <p className="p-5 text-sm text-muted-foreground">Belum ada cabang.</p> : (
          <div className="divide-y divide-border">
            {branches.map((branch) => (
              <article key={String(branch.id_cabang)} className="grid gap-3 p-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="font-semibold">{branch.nama_cabang}</h3>
                    <span className={`rounded-full px-2.5 py-1 text-xs ${branch.status_aktif ? 'bg-green-100 text-green-800' : 'bg-muted text-muted-foreground'}`}>{branch.status_aktif ? 'Aktif' : 'Nonaktif'}</span>
                  </div>
                  <dl className="mt-2 grid gap-1 text-sm text-muted-foreground">
                    <div className="flex items-start gap-2"><MapPin size={15} className="mt-0.5 shrink-0" aria-hidden="true" /><dd>{branch.alamat || 'Alamat belum diisi'}</dd></div>
                    <div className="flex items-center gap-2"><Phone size={15} className="shrink-0" aria-hidden="true" /><dd>{branch.no_kontak || 'Kontak belum diisi'}</dd></div>
                    <div className="flex items-center gap-2"><Bell size={15} className="shrink-0" aria-hidden="true" /><dd>{branch.no_wa_notifikasi ? `Notifikasi WhatsApp ke 0${branch.no_wa_notifikasi.slice(2)}` : 'Notifikasi hanya di lonceng (WhatsApp belum diisi)'}</dd></div>
                    <div className="flex items-center gap-2"><Users size={15} className="shrink-0" aria-hidden="true" /><dd>{branch.jumlah_capster} capster aktif · {branch.jumlah_admin} admin</dd></div>
                  </dl>
                </div>
                <button className="inline-flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm hover:bg-muted" onClick={() => { setSelected(branch); setError(''); setDialog('edit') }}><Pencil size={15} />Edit</button>
              </article>
            ))}
          </div>
        )}
      </section>
      <p className="text-xs text-muted-foreground">Cabang nonaktif tidak tampil di web customer dan tidak menerima booking baru; datanya tetap tersimpan. Cabang aktif terakhir tidak bisa dinonaktifkan ({activeCount} cabang aktif sekarang).</p>

      {dialog && (
        <Modal title={dialog === 'edit' ? 'Edit cabang' : 'Tambah cabang'} close={() => setDialog(null)}>
          <form key={`${dialog}-${String(selected?.id_cabang ?? 'baru')}`} onSubmit={(event) => void save(event)} className="grid gap-4 p-5">
            {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
            <label className="grid gap-1.5 text-sm">Nama cabang<input name="name" required minLength={2} maxLength={120} defaultValue={selected?.nama_cabang ?? ''} placeholder="Contoh: Cabang Dago" className={input} /></label>
            <label className="grid gap-1.5 text-sm">Alamat<textarea name="address" rows={2} maxLength={300} defaultValue={selected?.alamat ?? ''} className={input} /></label>
            <label className="grid gap-1.5 text-sm">Nomor kontak<input name="phone" inputMode="tel" defaultValue={selected?.no_kontak ?? ''} placeholder="Contoh: 081234567890" className={input} /></label>
            <label className="grid gap-1.5 text-sm">WhatsApp notifikasi admin<input name="whatsapp" inputMode="tel" defaultValue={selected?.no_wa_notifikasi ? `0${selected.no_wa_notifikasi.slice(2)}` : ''} placeholder="Contoh: 081234567890" className={input} /><span className="text-xs text-muted-foreground">Booking baru, DP dibayar, pembatalan, perubahan jadwal, dan customer terlambat dikirim ke nomor ini. Kosongkan kalau cukup lewat lonceng di web.</span></label>
            {dialog === 'edit' && <label className="flex items-center gap-2 text-sm"><input name="active" type="checkbox" defaultChecked={selected?.status_aktif ?? true} />Cabang aktif (tampil di web customer)</label>}
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setDialog(null)} className="rounded-lg border border-border px-4 py-2.5 text-sm">Batal</button>
              <button disabled={busy} className={primary}>{busy ? 'Menyimpan…' : dialog === 'edit' ? 'Simpan perubahan' : 'Tambah cabang'}</button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  )
}

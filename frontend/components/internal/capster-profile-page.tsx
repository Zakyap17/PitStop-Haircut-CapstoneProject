'use client'

// Profil capster: foto yang tampil di web customer diubah oleh capster sendiri (bukan admin).

import { useEffect, useRef, useState, type ChangeEvent } from 'react'
import { Upload } from 'lucide-react'
import { internalApi } from '@/lib/internal-api'
import { ImageCropper } from '@/components/internal/image-cropper'

type Profile = { name: string; specialization: string | null; photo: string | null }

export function CapsterProfilePage() {
  const [profile, setProfile] = useState<Profile | null>(null)
  const [cropFile, setCropFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    internalApi<{ profile: Profile }>('/api/internal/capster/profile')
      .then((result) => setProfile(result.profile))
      .catch((cause) => setError(cause instanceof Error ? cause.message : 'Profil gagal dimuat.'))
  }, [])

  function choose(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setError('')
    if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(file.type)) { setError('Pilih gambar JPG, PNG, WEBP, atau GIF.'); return }
    if (file.size > 15 * 1024 * 1024) { setError('Ukuran gambar maksimal 15 MB.'); return }
    setCropFile(file)
  }

  async function save(photo: string | null) {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await internalApi('/api/internal/capster/profile', { method: 'PATCH', body: JSON.stringify({ photo }) })
      setProfile((current) => (current ? { ...current, photo } : current))
      setNotice(photo ? 'Foto profil berhasil diperbarui. Foto baru tampil di web customer.' : 'Foto profil dihapus.')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Foto gagal disimpan.')
    } finally {
      setBusy(false)
      setCropFile(null)
    }
  }

  return (
    <section className="max-w-xl space-y-5 rounded-xl border border-border bg-card p-5">
      <div>
        <h2 className="font-semibold">Foto profil</h2>
        <p className="mt-1 text-sm text-muted-foreground">Foto ini tampil di halaman pilih kapster dan di beranda web customer. Setelah memilih gambar, geser dan zoom sampai pas di bingkai.</p>
      </div>
      {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
      {notice && <p role="status" className="rounded-lg bg-green-50 p-3 text-sm text-green-800">{notice}</p>}
      {profile ? (
        <div className="flex flex-wrap items-center gap-5">
          <div className="aspect-[4/5] w-32 shrink-0 overflow-hidden rounded-t-full rounded-b-xl bg-muted ring-2 ring-border">
            {profile.photo
              // eslint-disable-next-line @next/next/no-img-element
              ? <img src={profile.photo} alt={`Foto ${profile.name}`} className="size-full object-cover" />
              : <div className="grid size-full place-items-center px-2 text-center text-xs text-muted-foreground">Belum ada foto</div>}
          </div>
          <div className="space-y-2">
            <p className="font-medium">{profile.name}</p>
            {profile.specialization && <p className="text-sm text-muted-foreground">{profile.specialization}</p>}
            <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp,image/gif" onChange={choose} className="sr-only" />
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={busy} onClick={() => fileRef.current?.click()} className="inline-flex items-center gap-2 rounded-lg bg-primary px-3 py-2 text-sm font-semibold text-white disabled:opacity-50"><Upload size={16} />{profile.photo ? 'Ganti foto' : 'Pilih foto'}</button>
              {profile.photo && <button type="button" disabled={busy} onClick={() => void save(null)} className="rounded-lg border border-border px-3 py-2 text-sm text-red-700 disabled:opacity-50">Hapus foto</button>}
            </div>
            <p className="text-xs text-muted-foreground">Ukuran ideal 640 × 800 px (rasio 4:5).</p>
          </div>
        </div>
      ) : !error && <p className="text-sm text-muted-foreground">Memuat profil…</p>}
      {cropFile && <ImageCropper file={cropFile} aspect={4 / 5} outputWidth={640} rounded="top-full" title="Atur foto profil" sizeHint="640 × 800 px (rasio 4:5, sama dengan kartu kapster)" onCancel={() => setCropFile(null)} onDone={(url) => void save(url)} />}
    </section>
  )
}

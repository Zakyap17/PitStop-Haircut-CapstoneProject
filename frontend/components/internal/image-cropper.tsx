'use client'

// Dialog untuk menggeser dan memperbesar gambar di dalam bingkai berukuran tetap, seperti memasang foto profil di Instagram.
// Hasilnya JPEG yang sudah dipotong persis sebesar bingkai, jadi tidak ada bagian yang terpotong tak terduga di web customer.

import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { Minus, Plus } from 'lucide-react'

type Props = {
  /** Berkas yang dipilih pengguna. */
  file: File
  /** Rasio bingkai, lebar dibagi tinggi (3:4 galeri = 0.75, 4:5 foto capster = 0.8). */
  aspect: number
  /** Lebar hasil dalam piksel; tingginya mengikuti rasio. */
  outputWidth: number
  title: string
  /** Contoh: "900 × 1200 px". Ditampilkan sebagai panduan ukuran gambar. */
  sizeHint: string
  /** Bentuk bingkai: kotak berujung bulat dipakai untuk foto yang tampil melengkung di atas. */
  rounded?: 'xl' | 'top-full'
  onCancel: () => void
  onDone: (dataUrl: string) => void
}

const FRAME_WIDTH = 300
const MAX_ZOOM = 3

export function ImageCropper({ file, aspect, outputWidth, title, sizeHint, rounded = 'xl', onCancel, onDone }: Props) {
  const frameHeight = Math.round(FRAME_WIDTH / aspect)
  const [image, setImage] = useState<HTMLImageElement | null>(null)
  const [error, setError] = useState('')
  const [zoom, setZoom] = useState(1)
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const drag = useRef<{ x: number; y: number; originX: number; originY: number } | null>(null)

  useEffect(() => {
    const url = URL.createObjectURL(file)
    const next = new Image()
    next.onload = () => { setImage(next); setError('') }
    next.onerror = () => setError('Gambar tidak bisa dibuka. Pilih berkas JPG, PNG, WEBP, atau GIF yang lain.')
    next.src = url
    return () => URL.revokeObjectURL(url)
  }, [file])

  // Skala dasar membuat gambar memenuhi bingkai (tanpa celah kosong); zoom memperbesar dari situ.
  const baseScale = image ? Math.max(FRAME_WIDTH / image.naturalWidth, frameHeight / image.naturalHeight) : 1
  const scale = baseScale * zoom
  const displayWidth = image ? image.naturalWidth * scale : FRAME_WIDTH
  const displayHeight = image ? image.naturalHeight * scale : frameHeight

  const clamp = useCallback(
    (x: number, y: number, width: number, height: number) => ({
      x: Math.min(0, Math.max(FRAME_WIDTH - width, x)),
      y: Math.min(0, Math.max(frameHeight - height, y)),
    }),
    [frameHeight],
  )

  // Posisi awal: gambar di tengah bingkai.
  useEffect(() => {
    if (!image) return
    const width = image.naturalWidth * baseScale
    const height = image.naturalHeight * baseScale
    setOffset(clamp((FRAME_WIDTH - width) / 2, (frameHeight - height) / 2, width, height))
    setZoom(1)
  }, [image, baseScale, frameHeight, clamp])

  function changeZoom(next: number) {
    if (!image) return
    const value = Math.min(MAX_ZOOM, Math.max(1, next))
    // Zoom terhadap titik tengah bingkai supaya bagian yang sedang dilihat tidak melompat.
    const centerX = (FRAME_WIDTH / 2 - offset.x) / scale
    const centerY = (frameHeight / 2 - offset.y) / scale
    const nextScale = baseScale * value
    const width = image.naturalWidth * nextScale
    const height = image.naturalHeight * nextScale
    setZoom(value)
    setOffset(clamp(FRAME_WIDTH / 2 - centerX * nextScale, frameHeight / 2 - centerY * nextScale, width, height))
  }

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = { x: event.clientX, y: event.clientY, originX: offset.x, originY: offset.y }
  }
  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    if (!drag.current) return
    setOffset(clamp(drag.current.originX + event.clientX - drag.current.x, drag.current.originY + event.clientY - drag.current.y, displayWidth, displayHeight))
  }
  function onPointerUp() { drag.current = null }
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const step = 12
    const delta = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] }[event.key]
    if (!delta) return
    event.preventDefault()
    setOffset((current) => clamp(current.x + delta[0], current.y + delta[1], displayWidth, displayHeight))
  }

  function apply() {
    if (!image) return
    const canvas = document.createElement('canvas')
    canvas.width = outputWidth
    canvas.height = Math.round(outputWidth / aspect)
    const context = canvas.getContext('2d')
    if (!context) { setError('Peramban tidak mendukung pemotongan gambar.'); return }
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.imageSmoothingQuality = 'high'
    // Bagian gambar yang kelihatan di dalam bingkai, dalam piksel gambar asli.
    context.drawImage(image, -offset.x / scale, -offset.y / scale, FRAME_WIDTH / scale, frameHeight / scale, 0, 0, canvas.width, canvas.height)
    onDone(canvas.toDataURL('image/jpeg', 0.88))
  }

  const small = image ? image.naturalWidth < outputWidth * 0.6 : false
  const radius = rounded === 'top-full' ? 'rounded-t-full rounded-b-xl' : 'rounded-xl'

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-4">
      <section role="dialog" aria-modal="true" aria-label={title} className="max-h-[95vh] w-full max-w-md overflow-y-auto rounded-2xl bg-background p-5 shadow-2xl">
        <h2 className="text-lg font-semibold">{title}</h2>
        <p className="mt-1 text-sm text-muted-foreground">Geser gambar dan atur zoom sampai bagian yang kamu mau pas di bingkai. Bagian di luar bingkai tidak akan tampil.</p>
        {error && <p role="alert" className="mt-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
        <div className="mt-4 flex justify-center">
          <div
            tabIndex={0}
            role="img"
            aria-label="Bingkai pemotong gambar. Gunakan tombol panah untuk menggeser."
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            onKeyDown={onKeyDown}
            style={{ width: FRAME_WIDTH, height: frameHeight, touchAction: 'none' }}
            className={`relative cursor-grab overflow-hidden bg-muted outline-offset-2 ring-2 ring-primary active:cursor-grabbing ${radius}`}
          >
            {image && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={image.src} alt="" draggable={false} style={{ width: displayWidth, height: displayHeight, maxWidth: 'none', transform: `translate(${offset.x}px, ${offset.y}px)` }} className="pointer-events-none absolute top-0 left-0 select-none" />
            )}
            {!image && !error && <p className="grid h-full place-items-center text-sm text-muted-foreground">Memuat gambar…</p>}
          </div>
        </div>
        <div className="mt-4 flex items-center gap-3">
          <button type="button" aria-label="Perkecil" onClick={() => changeZoom(zoom - 0.2)} className="rounded-md border border-border p-1.5"><Minus className="size-4" aria-hidden="true" /></button>
          <input type="range" aria-label="Zoom" min={1} max={MAX_ZOOM} step={0.01} value={zoom} onChange={(event) => changeZoom(Number(event.target.value))} className="h-2 flex-1 accent-primary" />
          <button type="button" aria-label="Perbesar" onClick={() => changeZoom(zoom + 0.2)} className="rounded-md border border-border p-1.5"><Plus className="size-4" aria-hidden="true" /></button>
        </div>
        <p className="mt-3 text-xs text-muted-foreground">Ukuran yang pas: {sizeHint}. Gambar yang lebih besar dengan rasio yang sama tetap bisa dipakai; hasil akhirnya diperkecil otomatis.</p>
        {small && <p className="mt-2 rounded-lg bg-amber-50 p-2 text-xs text-amber-900">Gambar ini kecil dan bisa terlihat buram. Pakai gambar yang lebih besar kalau ada.</p>}
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" onClick={onCancel} className="rounded-lg border border-border px-4 py-2.5 text-sm">Batal</button>
          <button type="button" disabled={!image} onClick={apply} className="rounded-lg bg-primary px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50">Pakai gambar ini</button>
        </div>
      </section>
    </div>
  )
}

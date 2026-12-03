'use client'

import { Check, Save } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { FaceAnalysis } from '@/types/try-on'

const saveButton =
  'inline-flex shrink-0 items-center gap-1.5 rounded-full border border-foreground/15 bg-foreground/5 px-3 py-1.5 text-xs font-medium transition-colors hover:bg-foreground/10 disabled:cursor-default'

type SuggestionListProps = {
  analysis: FaceAnalysis
  /** Nama gaya yang sedang tersimpan untuk dilampirkan ke booking (null = belum ada). */
  savedName: string | null
  onSave: (name: string) => void
  onClear: () => void
}

/**
 * Hasil analisa AI dalam bentuk daftar bernomor: bentuk wajah dan jenis rambut, lalu saran gaya paling cocok lebih dulu, masing-masing
 * dengan alasan singkat. Dipakai di mode analisa saja, tanpa foto referensi. Satu gaya bisa disimpan untuk dilampirkan saat booking.
 */
export function SuggestionList({ analysis, savedName, onSave, onClear }: SuggestionListProps) {
  const items = analysis.suggestions ?? []

  return (
    <section aria-label="Hasil analisa AI" className="flex flex-col gap-4 rounded-[1.5rem] bg-card p-5 ring-1 ring-foreground/15">
      <header className="flex flex-col gap-1">
        <p className="text-[11px] font-medium tracking-[0.18em] text-muted-foreground uppercase">Hasil analisa AI</p>
        <p className="text-sm font-semibold">
          Bentuk wajah {analysis.faceShape || 'tidak terbaca'}
          {analysis.hairType ? ` · rambut ${analysis.hairType}` : ''}
        </p>
        {analysis.summary && <p className="text-sm leading-relaxed text-muted-foreground">{analysis.summary}</p>}
      </header>

      <div className="flex flex-col gap-2">
        <h3 className="text-sm font-semibold">{items.length} saran gaya untukmu</h3>
        <ol className="flex flex-col gap-2">
          {items.map((item, index) => {
            const saved = savedName === item.name
            return (
              <li key={item.name} className={cn('flex items-start gap-3 rounded-xl border p-3', saved ? 'border-accent' : 'border-border-strong')}>
                <span aria-hidden="true" className="grid size-7 shrink-0 place-items-center rounded-full bg-accent text-sm font-bold text-accent-foreground">
                  {index + 1}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="font-semibold">{item.name}</p>
                  {item.reason && <p className="mt-0.5 text-sm leading-relaxed text-muted-foreground">{item.reason}</p>}
                  <button
                    type="button"
                    aria-pressed={saved}
                    aria-label={saved ? `Batalkan simpan ${item.name}` : `Simpan gaya ${item.name}`}
                    onClick={() => (saved ? onClear() : onSave(item.name))}
                    className={cn(saveButton, 'mt-2', saved && 'border-accent text-accent')}
                  >
                    {saved ? <Check className="size-3.5" aria-hidden="true" /> : <Save className="size-3.5" aria-hidden="true" />}
                    {saved ? 'Tersimpan' : 'Simpan'}
                  </button>
                </div>
              </li>
            )
          })}
        </ol>
      </div>

      <p className="text-xs leading-relaxed text-muted-foreground" aria-live="polite">
        {savedName ? (
          <>
            <span className="font-semibold text-foreground">{savedName}</span> tersimpan. Pilih jadwal di{' '}
            <a href="#reservasi" className="text-accent underline underline-offset-4">
              form reservasi
            </a>
            .
          </>
        ) : (
          'Suka dengan salah satu gaya? Simpan, lalu lampirkan saat booking.'
        )}
      </p>
    </section>
  )
}

import { MapPin } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { Branch } from '@/types/catalog'

/**
 * Pilihan cabang untuk booking baru (hanya tampil kalau toko punya lebih dari satu cabang). Satu pilihan, bentuknya
 * sama dengan pilihan "Siapa saja" di langkah kapster supaya terasa satu keluarga.
 */
export function BranchList({ branches, selectedId, onSelect }: { branches: Branch[]; selectedId: number | null; onSelect: (id: number) => void }) {
  return (
    <div role="radiogroup" aria-label="Cabang" className="grid gap-3 sm:grid-cols-2">
      {branches.map((branch) => {
        const selected = branch.id === selectedId
        return (
          <button
            key={branch.id}
            type="button"
            role="radio"
            aria-checked={selected}
            onClick={() => onSelect(branch.id)}
            className={cn(
              'flex items-start gap-3 rounded-lg border px-4 py-3 text-left transition-colors',
              selected ? 'border-accent bg-accent/10' : 'border-border-strong hover:border-foreground/50',
            )}
          >
            <span aria-hidden="true" className={cn('mt-1 flex size-4 shrink-0 items-center justify-center rounded-full border-2', selected ? 'border-accent' : 'border-foreground/40')}>
              {selected && <span className="size-2 rounded-full bg-accent" />}
            </span>
            <span className="min-w-0">
              <span className="block text-sm font-semibold">{branch.name}</span>
              {branch.address && (
                <span className="mt-0.5 flex items-start gap-1 text-xs text-muted-foreground">
                  <MapPin className="mt-0.5 size-3 shrink-0" aria-hidden="true" />
                  <span>{branch.address}</span>
                </span>
              )}
            </span>
          </button>
        )
      })}
    </div>
  )
}

import { useEffect, useState } from 'react'
import { CATEGORY_LABELS, getCategories, setCategories } from '@/lib/stock-api'

// 分類は公開の時に自動で振り分ける。違っていた時だけ、ここで押して直す（直した値が優先される）
export function CategoryControl({ slug, vehicleId }: { slug: string; vehicleId: string }) {
  const [open, setOpen] = useState(false)
  const [cats, setCats] = useState<string[] | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open || cats) return
    getCategories(slug).then((r) => setCats(r.categories)).catch((e: unknown) => setError(e instanceof Error ? e.message : '分類を読めませんでした'))
  }, [open, cats, slug])

  async function toggle(key: string) {
    if (!cats) return
    const next = cats.includes(key) ? cats.filter((c) => c !== key) : [...cats, key]
    setBusy(true)
    setError('')
    try {
      setCats(await setCategories(slug, vehicleId, next))
    } catch (e) {
      setError(e instanceof Error ? e.message : '分類を保存できませんでした')
    } finally {
      setBusy(false)
    }
  }

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="text-xs text-white/30 hover:text-white underline underline-offset-4">
        カテゴリを変える
      </button>
    )
  }
  return (
    <div className="space-y-2">
      <p className="text-xs text-white/40">カテゴリ（押すと切り替わり、すぐ保存されます）</p>
      <div className="flex gap-2">
        {Object.entries(CATEGORY_LABELS).map(([key, name]) => (
          <button
            key={key}
            type="button"
            disabled={!cats || busy}
            onClick={() => toggle(key)}
            className={`px-3 py-1 text-xs border ${cats?.includes(key) ? 'border-brand-gold text-brand-gold' : 'border-white/20 text-white/50'}`}
          >
            {name}
          </button>
        ))}
      </div>
      {error && <p className="text-xs text-red-400">{error}</p>}
    </div>
  )
}

import { useEffect, useState } from 'react'
import { deleteField, doc, runTransaction, serverTimestamp } from 'firebase/firestore'
import { db } from '@/lib/firebase'
import { VEHICLES } from '@/lib/collections'
import { isOwner, purgeVehicle, restoreVehicle } from '@/lib/stock-api'
import { Button } from '@/components/ui/button'
import type { Vehicle } from '@/types'

// 社長だけに出る「片付けた車」。戻す（下書きとして通常の一覧へ）・完全に消す（R2 と車両データ）
export function ArchivedVehicles({ vehicles }: { vehicles: Vehicle[] }) {
  const [owner, setOwner] = useState(false)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    isOwner().then(setOwner).catch(() => setOwner(false))
  }, [])

  if (!owner || vehicles.length === 0) return null

  async function restore(v: Vehicle) {
    setBusy(v.id)
    setError('')
    try {
      // 公開ページは片付けたまま。戻した車は下書きになり、公開ボタンでまた出せる（先に公開先の一覧を戻す）
      await restoreVehicle(v.slug, v.id)
      // 車両データが残っている時だけ戻す（別の画面の完全な削除が先に済んでいたら、戻さない）
      await runTransaction(db, async (tx) => {
        const ref = doc(db, VEHICLES, v.id)
        const snap = await tx.get(ref)
        if (!snap.exists()) throw new Error('この車は完全に削除されています。')
        tx.update(ref, { archivedAt: deleteField(), status: 'draft', updatedAt: serverTimestamp() })
      })
    } catch (e) {
      setError(e instanceof Error ? e.message : '戻せませんでした')
    } finally {
      setBusy('')
    }
  }

  async function purge(v: Vehicle) {
    if (!window.confirm(`${v.basicInfo.name} を完全に削除します。公開用の本文・音声・価格・分類・車両データが消え、元に戻せません（写真の画像ファイルは残ります）。よろしいですか？`)) return
    setBusy(v.id)
    setError('')
    try {
      await purgeVehicle(v.slug, v.id)
      // 車両データは、まだ片付けたままの時だけ消す（別の画面で「戻す」が先に済んでいたら消さない）
      await runTransaction(db, async (tx) => {
        const ref = doc(db, VEHICLES, v.id)
        const snap = await tx.get(ref)
        if (!snap.exists()) return
        if (!snap.data().archivedAt) throw new Error('別の画面で「戻す」が済んでいたので、車両データは消していません。')
        tx.delete(ref)
      })
    } catch (e) {
      setError(e instanceof Error ? e.message : '完全な削除に失敗しました')
    } finally {
      setBusy('')
    }
  }

  return (
    <section className="mt-16 space-y-4">
      <h2 className="text-xs tracking-widest text-white/40">片付けた車（社長だけに表示）</h2>
      {error && <p className="text-xs text-red-400">{error}</p>}
      <ul className="divide-y divide-white/10 border border-white/10">
        {vehicles.map((v) => (
          <li key={v.id} className="flex items-center gap-4 px-5 py-3 text-sm text-white/70">
            <span className="flex-1 truncate">{v.basicInfo.name}（{v.basicInfo.year}年）</span>
            <Button variant="ghost" size="sm" disabled={busy === v.id} onClick={() => restore(v)}>戻す</Button>
            <Button variant="ghost" size="sm" disabled={busy === v.id} onClick={() => purge(v)} className="text-red-400 border-red-900/40">完全に削除</Button>
          </li>
        ))}
      </ul>
    </section>
  )
}

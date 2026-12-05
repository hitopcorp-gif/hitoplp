import { doc, runTransaction, serverTimestamp } from 'firebase/firestore'
import { db } from '@/lib/firebase'
import { VEHICLES } from '@/lib/collections'

// 編集の保存（本文・基本情報・写真・ナレーション）。開いた時の編集番号 editRev と今の番号が同じ時だけ書き、番号を1増やす。
// 別の画面が先に保存していたら書かずに断る（古い画面の値で、新しい保存を戻さないため）
export const EDIT_CONFLICT = '他の画面でこの車の内容が保存されました。画面を読み直してから、もう一度直してください。'

export async function saveVehicleEdits(id: string, expectedRev: number, updates: Record<string, unknown>): Promise<number> {
  const ref = doc(db, VEHICLES, id)
  return runTransaction(db, async (tx) => {
    const snap = await tx.get(ref)
    if (!snap.exists()) throw new Error('車両データが見つかりません。画面を読み直してください。')
    const raw: unknown = snap.data().editRev
    const rev = typeof raw === 'number' ? raw : 0
    if (rev !== expectedRev) throw new Error(EDIT_CONFLICT)
    tx.update(ref, { ...updates, editRev: rev + 1, updatedAt: serverTimestamp() })
    return rev + 1
  })
}

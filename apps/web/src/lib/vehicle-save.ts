import { doc, getDoc, runTransaction, serverTimestamp } from 'firebase/firestore'
import { db } from '@/lib/firebase'
import { VEHICLES } from '@/lib/collections'
import type { Vehicle } from '@/types'

// 編集の保存（本文・基本情報・写真・ナレーション）。開いた時の編集番号 editRev と今の番号が同じ時だけ書き、番号を1増やす。
// 別の画面が先に保存していたら書かずに断る（古い画面の値で、新しい保存を戻さないため）
export const EDITED_ELSEWHERE = 'ほかで直されました。読み直してください。'
export const EDIT_CONFLICT = `${EDITED_ELSEWHERE}この画面の直しは、まだ保存していません。`
const NOT_FOUND = '車両データが見つかりません。画面を読み直してください。'

const revOf = (raw: unknown) => (typeof raw === 'number' ? raw : 0)

export async function saveVehicleEdits(id: string, expectedRev: number, updates: Record<string, unknown>): Promise<number> {
  const ref = doc(db, VEHICLES, id)
  return runTransaction(db, async (tx) => {
    const snap = await tx.get(ref)
    if (!snap.exists()) throw new Error(NOT_FOUND)
    const rev = revOf(snap.data().editRev)
    if (rev !== expectedRev) throw new Error(EDIT_CONFLICT)
    tx.update(ref, { ...updates, editRev: rev + 1, updatedAt: serverTimestamp() })
    return rev + 1
  })
}

// 公開・売約の本文を作る車両データ。画面が読んだ（か、今保存した）編集番号のままの時だけ返す。片付けた車は公開しない
export async function readVehicleAt(id: string, expectedRev: number): Promise<Vehicle> {
  const snap = await getDoc(doc(db, VEHICLES, id))
  if (!snap.exists()) throw new Error(NOT_FOUND)
  const v = { id: snap.id, ...snap.data() } as Vehicle
  if (v.archivedAt) throw new Error('この車は片付け済みです。社長の画面で戻してから公開してください。')
  if (revOf(v.editRev) !== expectedRev) throw new Error(EDITED_ELSEWHERE)
  return v
}

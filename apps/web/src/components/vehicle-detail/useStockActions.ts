import { useCallback, useEffect, useRef, useState } from 'react'
import { doc, updateDoc, serverTimestamp } from 'firebase/firestore'
import { db } from '@/lib/firebase'
import { VEHICLES } from '@/lib/collections'
import { audioKeyFrom, getListingState, synthesizeAudio } from '@/lib/stock-api'
import { listVehicle, unlistVehicle } from '@/lib/publish'
import type { CarBasicInfo, CarPhoto, GeneratedContent, Vehicle } from '@/types'

// 公開・売約・非公開・削除（片付け）。ボタンと手順は今のまま、裏で「読んだ版」を付けて送る。
// 公開先（R2）が断った時（409 など）は Firestore の状態を変えず、1文だけ出す（読み直せばそのまま続けられる）

export type Latest = {
  content: GeneratedContent | null
  basicInfo: CarBasicInfo | null
  photos: CarPhoto[] | null
  detailPhotoUrls: [string, string, string, string] | undefined
}

type Args = {
  id: string | undefined
  vehicle: Vehicle | null
  setVehicle: (fn: (prev: Vehicle | null) => Vehicle | null) => void
  latest: Latest
  hasEdits: boolean
  saveEdits: () => Promise<void>
  onArchived: () => void
}

const message = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback)

export function useStockActions({ id, vehicle, setVehicle, latest, hasEdits, saveEdits, onArchived }: Args) {
  const [publishing, setPublishing] = useState(false)
  const [publishPhase, setPublishPhase] = useState('')
  const [publishError, setPublishError] = useState('')
  const [notice, setNotice] = useState('')
  const [listingVersion, setListingVersion] = useState<number | null>(null)
  const slug = vehicle?.slug
  const vehicleId = vehicle?.id
  const statusRef = useRef(vehicle?.status)
  statusRef.current = vehicle?.status

  const reloadListing = useCallback(async () => {
    if (!slug) return
    try {
      const s = await getListingState(slug)
      // 同じURLの行が別の車のもの（この車は一度も公開していない）なら、この車の版は 0 として扱う
      // （片付けは Firestore だけで済み、公開しようとすれば Worker が「別の車が使っています」で断る）
      const mine = !s.vehicleId || s.vehicleId === vehicleId
      setListingVersion(mine ? s.listingVersion : 0)
      setNotice(s.notice ?? '')
      // 状態の正は一覧。前の操作が「公開先は済んだが Firestore の保存だけ失敗」で終わっていても、
      // ボタンは一覧の状態で動くように画面を合わせ、Firestore も直しておく
      const truth = mine && s.status ? (s.status === 'archived' ? 'draft' : s.status) : null
      if (truth && vehicleId && statusRef.current !== truth) {
        setVehicle((prev) => (prev ? { ...prev, status: truth } : prev))
        await updateDoc(doc(db, VEHICLES, vehicleId), { status: truth, updatedAt: serverTimestamp() }).catch((e: unknown) => {
          console.warn('status repair failed:', message(e, ''))
        })
      }
    } catch (e) {
      setListingVersion(null)
      setPublishError(message(e, '公開状態を読めませんでした。画面を読み直してください。'))
    }
  }, [slug, vehicleId, setVehicle])

  useEffect(() => { void reloadListing() }, [reloadListing])

  async function run(phase: string, fallback: string, work: () => Promise<void>) {
    if (!id || !vehicle) return
    setPublishing(true)
    setPublishError('')
    setPublishPhase(phase)
    try {
      if (listingVersion === null) throw new Error('公開状態を読めていません。画面を読み直してください。')
      await work()
    } catch (e) {
      setPublishError(message(e, fallback))
    } finally {
      setPublishing(false)
      setPublishPhase('')
    }
  }

  function current(): { v: Vehicle; content: GeneratedContent | null } {
    const v = vehicle as Vehicle
    return {
      v: {
        ...v,
        basicInfo: latest.basicInfo ?? v.basicInfo,
        photos: latest.photos ?? v.photos,
        detailPhotoUrls: latest.detailPhotoUrls ?? v.detailPhotoUrls,
      },
      content: latest.content ?? v.generatedContent ?? null,
    }
  }

  // 公開ページの音声が無い車は、公開の時に一度だけ作る（今と同じ）
  async function ensureAudio(v: Vehicle, content: GeneratedContent): Promise<Vehicle> {
    if (v.audioKey || v.audioUrl || !content.narrationText) return v
    setPublishPhase('音声生成中...')
    try {
      const r = await synthesizeAudio(content.narrationText, v.slug, 'lp', v.id)
      await updateDoc(doc(db, VEHICLES, v.id), { audioUrl: r.audioUrl, audioKey: r.audioKey })
      setVehicle((prev) => (prev ? { ...prev, audioUrl: r.audioUrl, audioKey: r.audioKey } : prev))
      if (r.notice) setNotice(r.notice)
      return { ...v, audioUrl: r.audioUrl, audioKey: r.audioKey }
    } catch (e) {
      // 音声が作れなくても公開は続ける（音声のボタンが出ないだけ）
      console.warn('TTS skipped:', message(e, ''))
      return v
    }
  }

  async function list(status: 'published' | 'sold') {
    if (hasEdits) await saveEdits()
    const { v, content } = current()
    if (!content) throw new Error('コンテンツがまだ生成されていません')
    const withAudio = status === 'published' ? await ensureAudio(v, content) : v
    const r = await listVehicle(
      // /lp-publish で作った音声は住所しか持たないので、そこから鍵を取る（使ってよいかは Worker が確かめる）
      { vehicle: withAudio, content, status, expectedVersion: listingVersion ?? 0, audioKey: withAudio.audioKey ?? audioKeyFrom(withAudio.audioUrl ?? '') ?? undefined },
      setPublishPhase,
    )
    setListingVersion(r.listingVersion)
    setNotice(r.notice ?? '')
    // 公開先の更新が済んでから Firestore と画面の状態を変える
    await updateDoc(doc(db, VEHICLES, v.id), {
      status,
      ...(status === 'sold' ? { soldAt: serverTimestamp() } : { publishedAt: serverTimestamp() }),
      updatedAt: serverTimestamp(),
    })
    setVehicle((prev) => (prev ? { ...prev, status } : prev))
  }

  async function unlist(status: 'draft' | 'archived') {
    const v = vehicle as Vehicle
    setPublishPhase(status === 'archived' ? '片付けています...' : '一覧から外しています...')
    const r = await unlistVehicle(v, status, listingVersion ?? 0)
    setListingVersion(r.listingVersion)
    if (status === 'archived') {
      await updateDoc(doc(db, VEHICLES, v.id), { archivedAt: serverTimestamp(), updatedAt: serverTimestamp() })
      return
    }
    await updateDoc(doc(db, VEHICLES, v.id), { status: 'draft', updatedAt: serverTimestamp() })
    setVehicle((prev) => (prev ? { ...prev, status: 'draft' } : prev))
  }

  const handlePublish = () => {
    const next = vehicle?.status === 'published' ? 'draft' : 'published'
    return run('保存中...', '公開処理中にエラーが発生しました', () => (next === 'published' ? list('published') : unlist('draft')))
  }
  const handleMarkSold = () => run('売約済みに変更中...', '売約済みへの変更中にエラーが発生しました', () => list('sold'))
  // 一覧から外すのは何度やっても同じ結果なので、失敗してももう一度押せばやり直せる
  const handleRestoreFromSold = () => run('一覧から外しています...', '下書きに戻せませんでした', () => unlist('draft'))

  // 削除ボタン（中身は「片付け」）: 一覧の行を archived にして公開ページから消し、車両データに archivedAt を付けて
  // 通常の一覧から隠す。本文・写真・音声・価格・車両データは消さないので、社長の画面から戻せる
  async function handleDelete() {
    if (!window.confirm('このLPを削除しますか？')) return
    let done = false
    await run('片付けています...', '削除できませんでした。もう一度お試しください', async () => {
      await unlist('archived')
      done = true
    })
    if (done) onArchived()
  }

  return {
    publishing, publishPhase, publishError, setPublishError, notice, setNotice, listingVersion,
    reloadListing, handlePublish, handleMarkSold, handleRestoreFromSold, handleDelete,
  }
}

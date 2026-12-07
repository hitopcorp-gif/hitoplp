import { useCallback, useEffect, useRef, useState } from 'react'
import { doc, updateDoc, serverTimestamp } from 'firebase/firestore'
import { db } from '@/lib/firebase'
import { VEHICLES } from '@/lib/collections'
import { audioKeyFrom, getListingState, synthesizeAudio } from '@/lib/stock-api'
import { listVehicle, unlistVehicle } from '@/lib/publish'
import { EDITED_ELSEWHERE, readVehicleAt } from '@/lib/vehicle-save'
import type { GeneratedContent, Vehicle } from '@/types'

// 公開・売約・非公開・削除（片付け）。ボタンと手順は今のまま、裏で「読んだ版」を付けて送る。
// 公開先（R2）が断った時（409 など）は Firestore の状態を変えず、1文だけ出す（読み直せばそのまま続けられる）

// 編集の保存の結果（保存できたら新しい編集番号、できなければ画面に出す文）
export type SaveResult = { editRev: number } | { error: string }

type Args = {
  id: string | undefined
  vehicle: Vehicle | null
  setVehicle: (fn: (prev: Vehicle | null) => Vehicle | null) => void
  hasEdits: boolean
  saveEdits: () => Promise<SaveResult>
  onArchived: () => void
}

const message = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback)
const STALE = '他の画面で公開状態が変わりました。読み直してください。'
const FIRESTORE_LATER = '公開先は変わりました。車両データの保存だけ失敗したので、次に開いた時に直ります。'

export function useStockActions({ id, vehicle, setVehicle, hasEdits, saveEdits, onArchived }: Args) {
  const [publishing, setPublishing] = useState(false)
  const [publishPhase, setPublishPhase] = useState('')
  const [publishError, setPublishError] = useState('')
  const [notice, setNotice] = useState('')
  const [listingVersion, setListingVersion] = useState<number | null>(null)
  // 価格の版: 開いた時に一覧の窓口で読んだ版と、価格欄で読んだ（か保存した）版。価格欄を開いた後は、画面に出ている価格欄の版で照らす
  const [listedPricingVersion, setListedPricingVersion] = useState<number | null | undefined>(undefined)
  const [fieldPricingVersion, setPricingVersion] = useState<number | null>(null)
  const pricingVersion = fieldPricingVersion ?? listedPricingVersion
  const slug = vehicle?.slug
  const vehicleId = vehicle?.id
  const statusRef = useRef(vehicle?.status)
  statusRef.current = vehicle?.status
  const archivedRef = useRef(Boolean(vehicle?.archivedAt))
  archivedRef.current = Boolean(vehicle?.archivedAt)

  const reloadListing = useCallback(async () => {
    if (!slug) return
    try {
      const s = await getListingState(slug)
      // 同じURLの行が別の車のもの（この車は一度も公開していない）なら、この車の版は 0 として扱う
      // （片付けは Firestore だけで済み、公開しようとすれば Worker が「別の車が使っています」で断る）
      const mine = !s.vehicleId || s.vehicleId === vehicleId
      setListingVersion(mine ? s.listingVersion : 0)
      setListedPricingVersion(s.pricingVersion)
      setNotice(s.notice ?? '')
      // 状態の正は一覧。前の操作が「公開先は済んだが Firestore の保存だけ失敗」で終わっていても、
      // ボタンは一覧の状態で動くように画面を合わせ、Firestore も直しておく
      // 一覧では片付け済みなのに車両データに印が無い（片付けの途中で保存だけ失敗した）時は、印を付け直す
      // （直前にもう一度読み、社長の「戻す」と重なった時は付けない）
      if (mine && s.status === 'archived' && vehicleId && !archivedRef.current && (await getListingState(slug)).status === 'archived') {
        await updateDoc(doc(db, VEHICLES, vehicleId), { archivedAt: serverTimestamp(), updatedAt: serverTimestamp() }).catch((e: unknown) => {
          console.warn('archive repair failed:', message(e, ''))
        })
        setNotice('この車は片付け済みです。社長の画面で「戻す」を押すと、また公開できます。')
      }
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

  // 公開・売約の前に、公開先の版がこの画面で読んだ版のままかを確かめる（古い画面の編集で保存を上書きしない）
  async function checkVersion() {
    const s = await getListingState(vehicle?.slug ?? '')
    const mine = !s.vehicleId || s.vehicleId === vehicleId
    if ((mine ? s.listingVersion : 0) !== listingVersion) throw new Error(STALE)
  }

  // 公開先が変わったら、画面の状態は先に合わせる（Firestore の保存だけ失敗しても、古いボタンで逆の操作をさせない）
  async function recordStatus(v: Vehicle, fields: Record<string, unknown>, status: Vehicle['status']) {
    setVehicle((prev) => (prev ? { ...prev, status } : prev))
    try {
      await updateDoc(doc(db, VEHICLES, v.id), { ...fields, status, updatedAt: serverTimestamp() })
    } catch (e) {
      console.warn('status save failed:', message(e, ''))
      setNotice((prev) => (prev ? `${prev} ${FIRESTORE_LATER}` : FIRESTORE_LATER))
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

  async function list(status: 'published' | 'sold', republish = false) {
    // 直しは先に保存する（別の画面が先に保存していれば、保存は断られて何も変わらない）。そのあと公開先の版を確かめる
    let editRev = vehicle?.editRev ?? 0
    if (hasEdits) {
      const saved = await saveEdits()
      // ほかで直された時はその1文を、ほかの失敗は今までの文を出す
      if ('error' in saved) throw new Error(saved.error.startsWith(EDITED_ELSEWHERE) ? saved.error : '編集を保存できなかったので、公開していません。もう一度お試しください。')
      editRev = saved.editRev
    }
    await checkVersion()
    // 画面で見ていた版のままの時だけ公開する（ほかで直した中身を、見ないまま公開しない）
    const v = await readVehicleAt(vehicleId ?? '', editRev)
    const content = v.generatedContent
    if (!content) throw new Error('コンテンツがまだ生成されていません')
    const withAudio = status === 'published' ? await ensureAudio(v, content) : v
    const r = await listVehicle(
      // /lp-publish で作った音声は住所しか持たないので、そこから鍵を取る（使ってよいかは Worker が確かめる）
      { vehicle: withAudio, content, status, expectedVersion: listingVersion ?? 0, expectedPricingVersion: pricingVersion, republish, audioKey: withAudio.audioKey ?? audioKeyFrom(withAudio.audioUrl ?? '') ?? undefined },
      setPublishPhase,
    )
    setListingVersion(r.listingVersion)
    setNotice(r.notice ?? '')
    // 公開先の更新が済んでから画面と Firestore の状態を変える
    // 公開中のまま書き出し直した時は、公開した日を変えない
    const again = republish
    await recordStatus(v, status === 'sold' ? { soldAt: serverTimestamp() } : again ? {} : { publishedAt: serverTimestamp() }, status)
  }

  async function unlist(status: 'draft' | 'archived') {
    const v = vehicle as Vehicle
    setPublishPhase(status === 'archived' ? '片付けています...' : '一覧から外しています...')
    const r = await unlistVehicle(v, status, listingVersion ?? 0)
    setListingVersion(r.listingVersion)
    if (status === 'archived') {
      try {
        await updateDoc(doc(db, VEHICLES, v.id), { archivedAt: serverTimestamp(), updatedAt: serverTimestamp() })
      } catch {
        // 公開先はもう片付け済み（公開はできない）。押し直すか、次に開いた時に印が付く
        throw new Error('公開ページからは外しました。車両データの保存だけ失敗したので、もう一度「削除」を押してください。')
      }
      return
    }
    await recordStatus(v, {}, 'draft')
  }

  const handlePublish = () => {
    const next = vehicle?.status === 'published' ? 'draft' : 'published'
    return run('保存中...', '公開処理中にエラーが発生しました', () => (next === 'published' ? list('published') : unlist('draft')))
  }
  // 公開中のまま、今の車両データで書き出し直す（自動の道具が ?republish=1 で開いた時だけ使う。非公開の間を作らない）
  const handleRepublish = () => run('保存中...', '公開処理中にエラーが発生しました', () => list('published', true))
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
    publishing, publishPhase, publishError, setPublishError, notice, setNotice, listingVersion, setPricingVersion,
    reloadListing, handlePublish, handleRepublish, handleMarkSold, handleRestoreFromSold, handleDelete,
  }
}

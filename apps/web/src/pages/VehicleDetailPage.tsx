import { useState, useEffect, useRef } from 'react'
import { useParams, useNavigate, useSearchParams } from 'react-router-dom'
import { doc, getDoc, updateDoc, serverTimestamp } from 'firebase/firestore'
import { db } from '@/lib/firebase'
import { VEHICLES } from '@/lib/collections'
import { stripPriceForSns, synthesizeAudio, adminAudioBlobUrl } from '@/lib/stock-api'
import type { Vehicle, GeneratedContent, CarBasicInfo, CarPhoto } from '@/types'
import { Button } from '@/components/ui/button'
import { LpPreview } from '@/components/LpPreview'
import { generateContent } from '@/lib/ai'
import { generateVerticalImage, generateReelVideo, forgetUnsavedReelOutputs } from '@/lib/reel'
import { generateFeedImage, generateOgpImage } from '@/lib/sns-image'
import { mergeVideoAudio } from '@/lib/merge-video'
import { EditTab } from '@/components/vehicle-detail/EditTab'
import { AudioTab } from '@/components/vehicle-detail/AudioTab'
import { useAdminAudio } from '@/components/vehicle-detail/useAdminAudio'
import { PricingSection } from '@/components/vehicle-detail/PricingSection'
import { useStockActions, type SaveResult } from '@/components/vehicle-detail/useStockActions'
import { saveVehicleEdits } from '@/lib/vehicle-save'
import { refreshLegacySns, type SnsRefresh } from '@/lib/sns-text'
import { LP_PUBLIC_BASE, LP_PUBLIC_LABEL } from '@/lib/utils'
import {
  ChevronLeft, Eye, Globe, RotateCcw, BadgeCheck, Edit, Sparkles, Check, Trash2, Volume2,
  Video, Image, Copy, Download, Play, RefreshCw, Instagram, Film
} from 'lucide-react'
import { motion, AnimatePresence } from 'framer-motion'

export function VehicleDetailPage() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const [vehicle, setVehicle] = useState<Vehicle | null>(null)
  const [loading, setLoading] = useState(true)
  const [tab, setTab] = useState<'preview' | 'edit' | 'audio' | 'sns'>('preview')
  const [regenerating, setRegenerating] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [saveOk, setSaveOk] = useState(false)
  const [editedContent, setEditedContent] = useState<GeneratedContent | null>(null)
  const [detailPhotoUrls, setDetailPhotoUrls] = useState<[string, string, string, string] | undefined>(undefined)
  // 編集タブで basicInfo と photos も編集可能にするための state
  const [editedBasicInfo, setEditedBasicInfo] = useState<CarBasicInfo | null>(null)
  const [editedPhotos, setEditedPhotos] = useState<CarPhoto[] | null>(null)

  useEffect(() => {
    if (!id) return
    getDoc(doc(db, VEHICLES, id)).then((snap) => {
      if (snap.exists()) {
        const v = { id: snap.id, ...snap.data() } as Vehicle
        setVehicle(v)
        if (v.generatedContent) setEditedContent(v.generatedContent)
        if (v.detailPhotoUrls) setDetailPhotoUrls(v.detailPhotoUrls)
        setEditedBasicInfo(v.basicInfo)
        setEditedPhotos(v.photos)
      }
      setLoading(false)
    })
  }, [id])

  // 画面で実際に変えた項目だけ（開いただけの値は保存しない。別の画面で保存した新しい値を古い値で戻さないため）。
  // 読み込み・保存の時に同じ値を両方へ入れるので、変えた項目だけが別の値になる
  const dirty = {
    content: editedContent !== null && editedContent !== (vehicle?.generatedContent ?? null),
    detailPhotoUrls: detailPhotoUrls !== undefined && detailPhotoUrls !== vehicle?.detailPhotoUrls,
    basicInfo: editedBasicInfo !== null && editedBasicInfo !== vehicle?.basicInfo,
    photos: editedPhotos !== null && editedPhotos !== vehicle?.photos,
  }
  const hasEdits = dirty.content || dirty.detailPhotoUrls || dirty.basicInfo || dirty.photos
  const {
    publishing, publishPhase, publishError, notice, setNotice, listingVersion, setPricingVersion,
    handlePublish, handleRepublish, handleMarkSold, handleRestoreFromSold, handleDelete,
  } = useStockActions({
    id, vehicle, setVehicle, hasEdits,
    saveEdits: () => handleSaveEdit(),
    onArchived: () => navigate('/'),
  })

  // 自動の道具が公開中の車を書き出し直す時の開き方（/vehicle/{id}?republish=1）。普段の画面では「非公開にする」のまま
  // 公開中でない車では押せない（道具が下書きを新しく公開しない）
  const republish = searchParams.get('republish') === '1'

  // SNS の投稿文を価格なしで作り直した後、車両データと編集中の本文の両方を同じ中身にする
  // （本文タブの保存で旧い投稿文に戻さない。本文に保存していない直しがある時は、それを残したまま投稿文だけ合わせる）
  function applySnsRefresh(r: SnsRefresh) {
    if (!vehicle?.generatedContent) return
    const sns = { igCaption: r.caption, igHashtags: r.hashtags, tweetText: r.tweetText, reelNarration: r.reelNarration, snsPriceFree: true }
    const saved = { ...vehicle.generatedContent, ...sns }
    setVehicle((prev) => (prev ? { ...prev, generatedContent: saved, caption: r.caption, hashtags: r.hashtags, reelNarration: r.reelNarration, editRev: r.editRev } : prev))
    setEditedContent(dirty.content && editedContent ? { ...editedContent, ...sns } : saved)
  }

  async function handleRegenerate() {
    if (!vehicle) return
    setRegenerating(true)
    try {
      const content = await generateContent({
        basicInfo: vehicle.basicInfo,
        situation: vehicle.situation,
        colorTemplate: vehicle.colorTemplate,
      })
      // SNS の投稿文・リール原稿（上の階層に保存した旧い文）も、作り直した価格なしの文にそろえる
      const sns = { caption: content.igCaption, hashtags: content.igHashtags, reelNarration: content.reelNarration ?? '' }
      const editRev = await saveVehicleEdits(id!, vehicle.editRev ?? 0, { generatedContent: content, ...sns })
      setEditedContent(content)
      setVehicle((prev) => prev ? { ...prev, generatedContent: content, ...sns, editRev } : prev)
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : '文章を作り直せませんでした')
    } finally {
      setRegenerating(false)
    }
  }

  // 変えた項目だけを保存する。公開の前の保存が失敗したら、公開に進まない
  async function handleSaveEdit(): Promise<SaveResult> {
    if (!id) return { error: '保存に失敗しました' }
    setSaving(true)
    setSaveError('')
    setSaveOk(false)
    try {
      // updateDoc payload: 値があるフィールドだけ送る。
      // Firestore SDK の型 (UpdateData) は深いネストになるため、型を緩めて構築し any 経由で渡す。
      const updates: { [key: string]: unknown } = {}
      if (dirty.content && editedContent) updates.generatedContent = editedContent
      if (dirty.detailPhotoUrls && detailPhotoUrls) updates.detailPhotoUrls = detailPhotoUrls
      if (dirty.basicInfo && editedBasicInfo) updates.basicInfo = editedBasicInfo
      if (dirty.photos && editedPhotos) {
        // File オブジェクトは Firestore に保存できないので除去
        updates.photos = editedPhotos.map((p) => ({
          id: p.id,
          url: p.url,
          storageRef: p.storageRef ?? '',
          tag: p.tag,
          order: p.order,
          ...(p.urlVariants ? { urlVariants: p.urlVariants } : {}),
        }))
      }

      // 開いた後に別の画面が保存していたら、書かずに断る（lib/vehicle-save.ts）
      const editRev = await saveVehicleEdits(id, vehicle?.editRev ?? 0, updates)

      // ローカル vehicle state も同期（公開時に最新値が使われるように）
      setVehicle((prev) => {
        if (!prev) return prev
        const next: Vehicle = { ...prev, editRev }
        if (dirty.content && editedContent) next.generatedContent = editedContent
        if (dirty.detailPhotoUrls && detailPhotoUrls) next.detailPhotoUrls = detailPhotoUrls
        if (dirty.basicInfo && editedBasicInfo) next.basicInfo = editedBasicInfo
        if (dirty.photos && editedPhotos) next.photos = editedPhotos
        return next
      })

      setSaveOk(true)
      setTimeout(() => setSaveOk(false), 2500)
      return { editRev }
    } catch (e) {
      const error = e instanceof Error ? e.message : '保存に失敗しました'
      setSaveError(error)
      return { error }
    } finally {
      setSaving(false)
    }
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-dark-bg flex items-center justify-center">
        <p className="text-white/30 text-sm">読み込み中...</p>
      </div>
    )
  }

  if (!vehicle) {
    return (
      <div className="min-h-screen bg-dark-bg flex items-center justify-center">
        <p className="text-white/30 text-sm">車両が見つかりません</p>
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-dark-bg">
      {/* Header */}
      <header className="border-b border-white/10 px-8 py-5 flex items-center gap-4 sticky top-0 bg-dark-bg/80 backdrop-blur-md z-10">
        <Button variant="ghost" size="icon" onClick={() => navigate('/')} className="border-0">
          <ChevronLeft className="w-5 h-5" />
        </Button>
        <div className="flex-1 min-w-0">
          <p className="text-xs tracking-[0.25em] text-white/40 uppercase truncate">
            {vehicle.status === 'published' ? '公開中' : vehicle.status === 'sold' ? '売約済み' : '下書き'}
          </p>
          <h1 className="font-cormorant text-xl font-light text-white truncate">{vehicle.basicInfo.name}</h1>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          {publishError && (
            <span className="text-xs text-red-400 max-w-xs truncate" title={publishError}>
              ⚠ {publishError}
            </span>
          )}
          {vehicle.status === 'published' && (
            <a
              href={`${LP_PUBLIC_BASE}/${vehicle.slug}`}
              target="_blank"
              rel="noopener noreferrer"
              title="本番を開く"
              className="flex items-center justify-center w-8 h-8 border border-brand-gold/40 text-brand-gold hover:bg-brand-gold/10 transition-all"
            >
              <Globe className="w-4 h-4" />
            </a>
          )}
          <Button variant="ghost" size="sm" onClick={handleDelete} className="text-white/20 hover:text-red-400 border-white/10">
            <Trash2 className="w-4 h-4" />
          </Button>
          {vehicle.status === 'sold' ? (
            <Button variant="ghost" size="sm" onClick={handleRestoreFromSold} className="text-white/40 hover:text-white border-white/20">
              <RotateCcw className="w-4 h-4" />
              下書きに戻す
            </Button>
          ) : (
            <>
              <Button variant="ghost" size="sm" onClick={handleMarkSold} className="text-white/40 hover:text-amber-400 border-white/20">
                <BadgeCheck className="w-4 h-4" />
                売約済み
              </Button>
              <Button
                variant={vehicle.status === 'published' && !republish ? 'secondary' : 'default'}
                size="sm"
                onClick={republish ? handleRepublish : handlePublish}
                disabled={publishing || !vehicle.generatedContent || (republish && vehicle.status !== 'published')}
              >
                {publishing ? '処理中...' : republish ? (vehicle.status === 'published' ? '公開する' : '公開中ではありません') : vehicle.status === 'published' ? '非公開にする' : '公開する'}
              </Button>
            </>
          )}
        </div>
      </header>

      {/* Tabs */}
      <div className="border-b border-white/10 px-8 flex gap-8">
        {[
          { key: 'preview', label: 'プレビュー', icon: Eye },
          { key: 'edit', label: '編集', icon: Edit },
          { key: 'audio', label: '音声', icon: Volume2 },
          { key: 'sns', label: 'SNS素材', icon: Sparkles },
        ].map(({ key, label, icon: Icon }) => (
          <button
            key={key}
            onClick={() => setTab(key as typeof tab)}
            className={`flex items-center gap-2 py-4 text-sm border-b-2 transition-all -mb-px ${
              tab === key
                ? 'border-brand-gold text-white'
                : 'border-transparent text-white/40 hover:text-white/70'
            }`}
          >
            <Icon className="w-4 h-4" />
            {label}
          </button>
        ))}
      </div>

      <main className="px-8 py-8">
        {notice && (
          <p className="mb-6 text-xs text-amber-300 border border-amber-900/40 bg-amber-900/10 px-3 py-2 flex items-center justify-between gap-4">
            <span>{notice}</span>
            <button type="button" onClick={() => setNotice('')} className="text-white/40 hover:text-white">閉じる</button>
          </p>
        )}
        {tab === 'preview' && (
          <div className="space-y-6">
            {vehicle.status === 'published' && (
              <a
                href={`${LP_PUBLIC_BASE}/${vehicle.slug}`}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center justify-between px-5 py-3 bg-brand-gold/5 border border-brand-gold/30 hover:border-brand-gold transition-all group"
              >
                <div>
                  <p className="text-[10px] tracking-widest text-brand-gold/60 uppercase mb-0.5">公開中 — 本番URL</p>
                  <p className="text-sm text-brand-gold font-light">{LP_PUBLIC_LABEL}/{vehicle.slug}</p>
                </div>
                <Globe className="w-4 h-4 text-brand-gold/50 group-hover:text-brand-gold transition-colors" />
              </a>
            )}
            <div className="flex items-center justify-between">
              <p className="text-xs text-white/40">LPプレビュー</p>
              <Button
                variant="ghost"
                size="sm"
                onClick={handleRegenerate}
                disabled={regenerating}
                className="border-white/20 text-white/60 hover:text-white"
              >
                <RotateCcw className={`w-4 h-4 ${regenerating ? 'animate-spin' : ''}`} />
                {regenerating ? '再生成中...' : '全体再生成'}
              </Button>
            </div>
            {vehicle.generatedContent ? (
              <LpPreview
                vehicle={{
                  ...vehicle,
                  basicInfo: editedBasicInfo ?? vehicle.basicInfo,
                  photos: editedPhotos ?? vehicle.photos,
                  detailPhotoUrls: detailPhotoUrls ?? vehicle.detailPhotoUrls,
                }}
                content={editedContent ?? vehicle.generatedContent}
              />
            ) : (
              <div className="border border-white/10 p-16 text-center">
                <p className="text-white/30 text-sm mb-6">コンテンツがまだ生成されていません</p>
                <Button onClick={handleRegenerate} disabled={regenerating}>
                  <Sparkles className="w-4 h-4" />
                  LP を生成する
                </Button>
              </div>
            )}
          </div>
        )}

        {tab === 'edit' && editedContent && editedBasicInfo && editedPhotos && (
          <EditTab
            pricing={
              <PricingSection
                slug={vehicle.slug}
                vehicleId={vehicle.id}
                basicInfo={editedBasicInfo ?? vehicle.basicInfo}
                published={listingVersion !== null && (vehicle.status === 'published' || vehicle.status === 'sold')}
                onLoaded={setPricingVersion}
                onSaved={(version) => { setNotice(''); setPricingVersion(version) }}
              />
            }
            content={editedContent}
            onChange={setEditedContent}
            onSave={handleSaveEdit}
            saving={saving}
            saveError={saveError}
            saveOk={saveOk}
            basicInfo={editedBasicInfo}
            onBasicInfoChange={setEditedBasicInfo}
            photos={editedPhotos}
            onPhotosChange={setEditedPhotos}
            detailPhotoUrls={detailPhotoUrls}
            onDetailPhotoUrlsChange={setDetailPhotoUrls}
          />
        )}

        {tab === 'audio' && editedContent && (
          <AudioTab
            vehicleId={id!}
            slug={vehicle.slug}
            content={editedContent}
            audioUrl={vehicle.audioUrl}
            saveNarration={async (narrationText) => {
              const editRev = await saveVehicleEdits(id!, vehicle.editRev ?? 0, { 'generatedContent.narrationText': narrationText })
              // 本文に保存していない直しがある時は、それを残したまま原稿だけ合わせる（保存済みの値とは別の物にして「直しあり」のまま）
              const saved = { ...(vehicle.generatedContent ?? editedContent), narrationText }
              setVehicle((prev) => (prev ? { ...prev, generatedContent: saved, editRev } : prev))
              setEditedContent(dirty.content ? { ...editedContent, narrationText } : saved)
            }}
            onAudioUrlChange={(url, audioKey) => setVehicle((prev) => prev ? { ...prev, audioUrl: url, audioKey } : prev)}
          />
        )}

        {tab === 'sns' && vehicle.generatedContent && (
          <SnsTab vehicle={vehicle} vehicleId={id!} onSnsRefreshed={applySnsRefresh}
            onOgpSaved={(ogpImageUrl, editRev) => setVehicle((prev) => (prev ? { ...prev, ogpImageUrl, editRev } : prev))} />
        )}
      </main>

      {/* Full-screen processing overlay */}
      <AnimatePresence>
        {(publishing || regenerating) && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 bg-dark-bg/90 backdrop-blur-sm flex items-center justify-center"
          >
            <div className="flex flex-col items-center gap-6">
              {/* Animated ring */}
              <div className="relative w-20 h-20">
                <motion.div
                  className="absolute inset-0 rounded-full border-2 border-brand-gold/20"
                />
                <motion.div
                  className="absolute inset-0 rounded-full border-2 border-transparent border-t-brand-gold"
                  animate={{ rotate: 360 }}
                  transition={{ duration: 1, repeat: Infinity, ease: 'linear' }}
                />
                <motion.div
                  className="absolute inset-1 rounded-full border border-transparent border-b-brand-gold/40"
                  animate={{ rotate: -360 }}
                  transition={{ duration: 1.8, repeat: Infinity, ease: 'linear' }}
                />
                <div className="absolute inset-0 flex items-center justify-center">
                  {publishing ? (
                    <Globe className="w-6 h-6 text-brand-gold" />
                  ) : (
                    <Sparkles className="w-6 h-6 text-brand-gold" />
                  )}
                </div>
              </div>

              {/* Phase text */}
              <div className="text-center space-y-2">
                <motion.p
                  className="text-sm text-white font-light"
                  key={publishing ? publishPhase : 'regen'}
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.25 }}
                >
                  {publishing ? (publishPhase || '処理中...') : 'AIコンテンツ生成中...'}
                </motion.p>
                <p className="text-xs text-white/30">しばらくお待ちください</p>
              </div>

              {/* Pulsing dots */}
              <div className="flex gap-1.5">
                {[0, 1, 2].map((i) => (
                  <motion.div
                    key={i}
                    className="w-1.5 h-1.5 rounded-full bg-brand-gold/60"
                    animate={{ opacity: [0.3, 1, 0.3] }}
                    transition={{ duration: 1.2, repeat: Infinity, delay: i * 0.2 }}
                  />
                ))}
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}


function SnsTab({ vehicle, vehicleId, onSnsRefreshed, onOgpSaved }: {
  vehicle: Vehicle; vehicleId: string; onSnsRefreshed: (r: SnsRefresh) => void; onOgpSaved: (url: string, editRev: number) => void
}) {
  const content = vehicle.generatedContent!
  const [reelPhase, setReelPhase] = useState('')
  const [reelError, setReelError] = useState('')
  const [generatingReel, setGeneratingReel] = useState(false)
  const [generatingFeed, setGeneratingFeed] = useState(false)
  const [generatingOgp, setGeneratingOgp] = useState(false)

  // Editable fields (init from vehicle, fallback to generatedContent)
  const [caption, setCaption] = useState(vehicle.caption ?? content.igCaption ?? '')
  const [hashtags, setHashtags] = useState(vehicle.hashtags ?? content.igHashtags ?? '')
  const [reelNarrationText, setReelNarrationText] = useState(vehicle.reelNarration ?? content.reelNarration ?? '')
  const [generatingReelAudio, setGeneratingReelAudio] = useState(false)
  const [reelAudioError, setReelAudioError] = useState('')

  // Local state for URLs (mirrors vehicle)
  const [verticalImageUrl, setVerticalImageUrl] = useState(vehicle.verticalImageUrl ?? '')
  const [reelVideoUrl, setReelVideoUrl] = useState(vehicle.reelVideoUrl ?? '')
  // 前の版で作ったリール音声は価格を読んでいることがあるので使わない（作り直すと使える）
  const [reelAudioUrl, setReelAudioUrl] = useState(vehicle.reelAudioPriceFree ? (vehicle.reelAudioUrl ?? '') : '')
  const [feedImageUrl, setFeedImageUrl] = useState(vehicle.feedImageUrl ?? '')
  const [ogpImageUrl, setOgpImageUrl] = useState(vehicle.ogpImageUrl ?? '')

  const [copied, setCopied] = useState('')
  // 価格を渡さずに作った投稿文か（車両データの印。作り直すと親の車両データも変わる）。
  // 前の版の投稿文は、コピー・リール音声の時に価格なしで作り直してから使う
  const snsFresh = Boolean(content.snsPriceFree)
  const [refreshingSns, setRefreshingSns] = useState(false)
  const [copyNotice, setCopyNotice] = useState('')
  async function ensureFreshSns(): Promise<SnsRefresh | null> {
    if (snsFresh) return null
    setRefreshingSns(true)
    try {
      const r = await refreshLegacySns(vehicle)
      onSnsRefreshed(r)
      setCaption(r.caption)
      setHashtags(r.hashtags)
      setReelNarrationText(r.reelNarration)
      setCopyNotice('前の版で作った投稿文だったので、価格なしで作り直しました。')
      return r
    } finally {
      setRefreshingSns(false)
    }
  }
  async function copyCaption() {
    let r: SnsRefresh | null
    try {
      r = await ensureFreshSns()
    } catch (e) {
      window.alert(e instanceof Error ? e.message : '投稿文を作り直せませんでした')
      return
    }
    await copyText(`${r?.caption ?? caption}\n\n${r?.hashtags ?? hashtags}`, 'caption')
  }
  const [savedCaption, setSavedCaption] = useState(false)
  const [mergingVideo, setMergingVideo] = useState(false)
  const [mergePhase, setMergePhase] = useState('')
  const [mergeError, setMergeError] = useState('')

  const heroUrl = vehicle.photos.find(p => p.tag === 'hero')?.url ?? vehicle.photos[0]?.url ?? ''
  const isPublished = vehicle.status === 'published' || vehicle.status === 'sold'
  const reelAudioRef = useRef<HTMLAudioElement>(null)
  // 音声はログインが要る窓口から読む（試聴・ダウンロード・動画との結合）
  const reelAudioPlayable = useAdminAudio(reelAudioUrl || undefined)

  async function handleGenerateReel() {
    if (!heroUrl) return
    setGeneratingReel(true)
    setReelError('')
    try {
      // Step 1: 縦長画像生成
      setReelPhase('縦長画像を生成中...')
      let vUrl = verticalImageUrl
      if (!vUrl) {
        vUrl = await generateVerticalImage(heroUrl, vehicle.slug, setReelPhase)
        setVerticalImageUrl(vUrl)
        await updateDoc(doc(db, VEHICLES, vehicleId), { verticalImageUrl: vUrl })
      }

      // Step 2: リール動画生成
      setReelPhase('リール動画を生成中（5〜10分）...')
      const videoUrl = await generateReelVideo(vUrl, vehicle.slug, setReelPhase)
      setReelVideoUrl(videoUrl)
      await updateDoc(doc(db, VEHICLES, vehicleId), { reelVideoUrl: videoUrl })
      setReelPhase('')
    } catch (e) {
      console.error('Reel generation error:', e)
      setReelError(e instanceof Error ? e.message : 'リール動画の生成に失敗しました')
      setReelPhase('')
    } finally {
      setGeneratingReel(false)
    }
  }

  async function handleRegenerateReel() {
    // Clear vertical image to force re-generation
    forgetUnsavedReelOutputs(vehicle.slug)
    setVerticalImageUrl('')
    await updateDoc(doc(db, VEHICLES, vehicleId), { verticalImageUrl: '', reelVideoUrl: '' })
    setReelVideoUrl('')
    handleGenerateReel()
  }

  async function handleGenerateReelAudio() {
    if (!reelNarrationText.trim()) return
    setGeneratingReelAudio(true)
    setReelAudioError('')
    try {
      // 前の版の原稿なら、価格なしで作り直したものを使う（作り直した原稿は保存済み）
      const fresh = await ensureFreshSns()
      const text = fresh?.reelNarration ?? reelNarrationText
      if (!fresh) {
        await updateDoc(doc(db, VEHICLES, vehicleId), {
          reelNarration: text,
          updatedAt: serverTimestamp(),
        })
      }
      // リール用の音声（公開ページには使わない）
      const r = await synthesizeAudio(text, vehicle.slug, 'reel', vehicleId)
      setReelAudioUrl(r.audioUrl)
      await updateDoc(doc(db, VEHICLES, vehicleId), { reelAudioUrl: r.audioUrl, reelAudioPriceFree: true })
      if (reelAudioRef.current) reelAudioRef.current.load()
    } catch (e) {
      setReelAudioError(e instanceof Error ? e.message : '音声生成に失敗しました')
    } finally {
      setGeneratingReelAudio(false)
    }
  }

  async function handleGenerateFeed() {
    if (!heroUrl) return
    setGeneratingFeed(true)
    try {
      const url = await generateFeedImage(heroUrl, vehicle.slug)
      setFeedImageUrl(url)
      await updateDoc(doc(db, VEHICLES, vehicleId), { feedImageUrl: url })
    } catch (e) {
      console.error('Feed image error:', e)
    } finally {
      setGeneratingFeed(false)
    }
  }

  async function handleGenerateOgp() {
    if (!heroUrl) return
    setGeneratingOgp(true)
    try {
      const url = await generateOgpImage(heroUrl, vehicle.slug, vehicle.basicInfo.name)
      // OGP画像は公開ページの og:image に入るので、編集番号つきで保存する（公開の版の確かめに含める）
      const editRev = await saveVehicleEdits(vehicleId, vehicle.editRev ?? 0, { ogpImageUrl: url })
      setOgpImageUrl(url)
      onOgpSaved(url, editRev)
    } catch (e) {
      console.error('OGP image error:', e)
    } finally {
      setGeneratingOgp(false)
    }
  }

  async function handleSaveCaption() {
    await updateDoc(doc(db, VEHICLES, vehicleId), {
      caption,
      hashtags,
      updatedAt: serverTimestamp(),
    })
    setSavedCaption(true)
    setTimeout(() => setSavedCaption(false), 2500)
  }

  async function handleMergeDownload() {
    if (!reelVideoUrl) return
    setMergingVideo(true)
    setMergeError('')
    try {
      const blob = await mergeVideoAudio(reelVideoUrl, reelAudioUrl ? (reelAudioPlayable || await adminAudioBlobUrl(reelAudioUrl)) : '', setMergePhase)

      // モバイル: Web Share API で写真アプリに保存
      if (navigator.share && /iPhone|iPad|Android/i.test(navigator.userAgent)) {
        const file = new File([blob], `${vehicle.slug}-reel-final.mp4`, { type: 'video/mp4' })
        if (navigator.canShare?.({ files: [file] })) {
          await navigator.share({ files: [file] })
          setMergingVideo(false)
          return
        }
      }

      // デスクトップ: ダウンロード
      const blobUrl = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = blobUrl
      a.download = `${vehicle.slug}-reel-final.mp4`
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      URL.revokeObjectURL(blobUrl)
    } catch (e) {
      console.error('Merge error:', e)
      setMergeError(e instanceof Error ? e.message : '結合に失敗しました')
    } finally {
      setMergingVideo(false)
      setMergePhase('')
    }
  }

  // コピーの時に Worker が金額を外す（保存済みの投稿文に旧価格が入っていても出さない）
  async function copyText(text: string, label: string) {
    let out = text
    try {
      out = await stripPriceForSns(text)
    } catch (e) {
      setCopied('')
      window.alert(`コピーできませんでした（${e instanceof Error ? e.message : String(e)}）`)
      return
    }
    try {
      await navigator.clipboard.writeText(out)
    } catch {
      // 作り直しに時間がかかると、ブラウザがコピーを断ることがある（作り直した文は画面に出ているので、押し直せばすぐコピーできる）
      window.alert('コピーできませんでした。もう一度「コピー」を押してください。')
      return
    }
    setCopied(label)
    setTimeout(() => setCopied(''), 2000)
  }

  async function downloadUrl(url: string, filename: string) {
    try {
      const res = await fetch(url)
      const blob = await res.blob()

      // モバイル: Web Share API で写真アプリに保存可能
      if (navigator.share && /iPhone|iPad|Android/i.test(navigator.userAgent)) {
        const ext = filename.split('.').pop()?.toLowerCase()
        const mimeMap: Record<string, string> = { mp4: 'video/mp4', mp3: 'audio/mpeg', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png' }
        const mime = mimeMap[ext ?? ''] ?? blob.type
        const file = new File([blob], filename, { type: mime })
        if (navigator.canShare?.({ files: [file] })) {
          await navigator.share({ files: [file] })
          return
        }
      }

      // デスクトップ: ダウンロードフォルダに保存
      const blobUrl = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = blobUrl
      a.download = filename
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      URL.revokeObjectURL(blobUrl)
    } catch {
      // Fallback: open in new tab
      window.open(url, '_blank')
    }
  }

  if (!isPublished) {
    return (
      <div className="max-w-2xl">
        <div className="border border-white/10 p-12 text-center space-y-4">
          <Instagram className="w-8 h-8 text-white/20 mx-auto" />
          <p className="text-sm text-white/40">LPを公開するとSNS素材が利用可能になります</p>
        </div>
      </div>
    )
  }

  return (
    <div className="max-w-2xl space-y-6">
      <div>
        <h2 className="font-cormorant text-2xl font-light text-white mb-1">SNS素材</h2>
        <p className="text-xs text-white/30">各素材は独立して生成・再生成できます</p>
      </div>

      {/* ── リール動画 ── */}
      <div className="border border-white/10">
        <div className="px-5 py-4 border-b border-white/5 flex items-center gap-2">
          <Video className="w-4 h-4 text-brand-gold/60" />
          <span className="text-xs tracking-widest text-white/50 uppercase">リール動画</span>
        </div>
        <div className="p-5 space-y-4">
          {reelVideoUrl ? (
            <>
              <video
                src={`${reelVideoUrl}?t=${Date.now()}`}
                controls
                className="w-full max-w-xs mx-auto aspect-[9/16] bg-black object-contain"
              />
              <div className="flex gap-3 justify-center">
                <Button variant="ghost" size="sm" onClick={() => downloadUrl(reelVideoUrl, `${vehicle.slug}-reel.mp4`)} className="border-white/20 text-white/50">
                  <Download className="w-3.5 h-3.5" /> ダウンロード
                </Button>
                <Button variant="ghost" size="sm" onClick={handleRegenerateReel} disabled={generatingReel} className="border-white/20 text-white/50">
                  <RefreshCw className={`w-3.5 h-3.5 ${generatingReel ? 'animate-spin' : ''}`} /> 再生成
                </Button>
              </div>
            </>
          ) : (
            <div className="text-center py-6 space-y-4">
              {generatingReel ? (
                <div className="space-y-4">
                  <div className="relative w-16 h-16 mx-auto">
                    <motion.div className="absolute inset-0 rounded-full border-2 border-brand-gold/20" />
                    <motion.div
                      className="absolute inset-0 rounded-full border-2 border-transparent border-t-brand-gold"
                      animate={{ rotate: 360 }}
                      transition={{ duration: 1, repeat: Infinity, ease: 'linear' }}
                    />
                    <div className="absolute inset-0 flex items-center justify-center">
                      <Video className="w-5 h-5 text-brand-gold" />
                    </div>
                  </div>
                  <motion.p
                    className="text-sm text-white/60"
                    key={reelPhase}
                    initial={{ opacity: 0, y: 4 }}
                    animate={{ opacity: 1, y: 0 }}
                  >
                    {reelPhase || '生成中...'}
                  </motion.p>
                  <p className="text-xs text-white/25">動画生成には5〜10分かかります</p>
                </div>
              ) : (
                <>
                  <Video className="w-8 h-8 text-white/15 mx-auto" />
                  <p className="text-xs text-white/30">ヒーロー写真から9:16リール動画を生成します</p>
                  <Button size="sm" onClick={handleGenerateReel} disabled={!heroUrl}>
                    <Play className="w-3.5 h-3.5" /> 動画を生成
                  </Button>
                </>
              )}
            </div>
          )}
          {reelError && <p className="text-xs text-red-400 border border-red-900/40 bg-red-900/10 px-3 py-2">{reelError}</p>}
        </div>
      </div>

      {/* ── 結合済みリール動画 ── */}
      {reelVideoUrl && (
        <div className="border border-brand-gold/20 bg-brand-gold/5">
          <div className="px-5 py-4 border-b border-brand-gold/10 flex items-center gap-2">
            <Film className="w-4 h-4 text-brand-gold/60" />
            <span className="text-xs tracking-widest text-white/50 uppercase">結合済みリール（動画+音声）</span>
          </div>
          <div className="p-5 space-y-3">
            <p className="text-xs text-white/40">{reelAudioUrl ? '動画とナレーションを1つのファイルに結合してダウンロードします。' : '動画内の音声を確認してそのまま保存します。ナレーションの内容は投稿前に試聴してください。'}</p>
            <div className="flex items-center gap-3">
              <Button size="sm" onClick={handleMergeDownload} disabled={mergingVideo}>
                {mergingVideo ? (
                  <><RefreshCw className="w-3.5 h-3.5 animate-spin" /> {mergePhase || '結合中...'}</>
                ) : (
                  <><Download className="w-3.5 h-3.5" /> 結合してダウンロード</>
                )}
              </Button>
            </div>
            {mergeError && <p className="text-xs text-red-400 border border-red-900/40 bg-red-900/10 px-3 py-2">{mergeError}</p>}
          </div>
        </div>
      )}

      {/* ── リールナレーション ── */}
      <div className="border border-white/10">
        <div className="px-5 py-4 border-b border-white/5 flex items-center gap-2">
          <Volume2 className="w-4 h-4 text-brand-gold/60" />
          <span className="text-xs tracking-widest text-white/50 uppercase">リールナレーション</span>
        </div>
        <div className="p-5 space-y-4">
          <p className="text-xs text-white/30">テキストを編集してから「音声を生成」してください。Instagramでリール動画に重ねて使います。</p>
          <textarea
            value={reelNarrationText}
            onChange={(e) => setReelNarrationText(e.target.value)}
            rows={4}
            className="w-full border border-white/20 bg-transparent p-3 text-sm text-white/80 leading-relaxed focus:border-brand-gold focus:outline-none resize-none font-mono"
            placeholder="リールナレーションテキスト..."
          />
          <div className="flex items-center gap-3">
            <Button size="sm" onClick={handleGenerateReelAudio} disabled={generatingReelAudio || refreshingSns || !reelNarrationText.trim()}>
              <Volume2 className={`w-3.5 h-3.5 ${generatingReelAudio ? 'animate-pulse' : ''}`} />
              {generatingReelAudio ? '生成中...' : '音声を生成'}
            </Button>
          </div>

          {/* Reel audio generation progress */}
          <AnimatePresence>
            {generatingReelAudio && (
              <motion.div
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: 'auto' }}
                exit={{ opacity: 0, height: 0 }}
                className="overflow-hidden"
              >
                <div className="border border-brand-gold/20 bg-brand-gold/5 p-4 flex items-center gap-4">
                  <motion.div
                    className="w-8 h-8 rounded-full border-2 border-transparent border-t-brand-gold shrink-0"
                    animate={{ rotate: 360 }}
                    transition={{ duration: 1, repeat: Infinity, ease: 'linear' }}
                  />
                  <p className="text-sm text-white/60">ElevenLabsで音声を生成しています...</p>
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          {reelAudioUrl && (
            <div className="space-y-3 pt-2">
              <audio ref={reelAudioRef} controls className="w-full" key={reelAudioPlayable}>
                {reelAudioPlayable && <source src={reelAudioPlayable} type="audio/mpeg" />}
              </audio>
              <Button variant="ghost" size="sm" onClick={async () => downloadUrl(reelAudioPlayable || await adminAudioBlobUrl(reelAudioUrl), `${vehicle.slug}-reel-narration.mp3`)} className="border-white/20 text-white/50">
                <Download className="w-3.5 h-3.5" /> ダウンロード
              </Button>
            </div>
          )}
          {reelAudioError && <p className="text-xs text-red-400 border border-red-900/40 bg-red-900/10 px-3 py-2">{reelAudioError}</p>}
        </div>
      </div>

      {/* ── フィード画像 ── */}
      <div className="border border-white/10">
        <div className="px-5 py-4 border-b border-white/5 flex items-center gap-2">
          <Image className="w-4 h-4 text-brand-gold/60" />
          <span className="text-xs tracking-widest text-white/50 uppercase">フィード画像（1080x1080）</span>
        </div>
        <div className="p-5 space-y-4">
          {feedImageUrl ? (
            <>
              <img src={`${feedImageUrl}?t=${Date.now()}`} alt="Feed" className="w-full max-w-xs mx-auto aspect-square object-cover" />
              <div className="flex gap-3 justify-center">
                <Button variant="ghost" size="sm" onClick={() => downloadUrl(feedImageUrl, `${vehicle.slug}-feed.jpg`)} className="border-white/20 text-white/50">
                  <Download className="w-3.5 h-3.5" /> ダウンロード
                </Button>
                <Button variant="ghost" size="sm" onClick={handleGenerateFeed} disabled={generatingFeed} className="border-white/20 text-white/50">
                  <RefreshCw className={`w-3.5 h-3.5 ${generatingFeed ? 'animate-spin' : ''}`} /> 再生成
                </Button>
              </div>
            </>
          ) : (
            <div className="text-center py-6 space-y-4">
              <Button size="sm" onClick={handleGenerateFeed} disabled={generatingFeed || !heroUrl}>
                {generatingFeed ? (
                  <><RefreshCw className="w-3.5 h-3.5 animate-spin" /> 生成中...</>
                ) : (
                  <><Image className="w-3.5 h-3.5" /> フィード画像を生成</>
                )}
              </Button>
            </div>
          )}
        </div>
      </div>

      {/* ── OGP画像 ── */}
      <div className="border border-white/10">
        <div className="px-5 py-4 border-b border-white/5 flex items-center gap-2">
          <Globe className="w-4 h-4 text-brand-gold/60" />
          <span className="text-xs tracking-widest text-white/50 uppercase">OGP画像（1200x630）</span>
        </div>
        <div className="p-5 space-y-4">
          {ogpImageUrl ? (
            <>
              <img src={`${ogpImageUrl}?t=${Date.now()}`} alt="OGP" className="w-full aspect-[1200/630] object-cover" />
              <div className="flex gap-3 justify-center">
                <Button variant="ghost" size="sm" onClick={() => downloadUrl(ogpImageUrl, `${vehicle.slug}-ogp.jpg`)} className="border-white/20 text-white/50">
                  <Download className="w-3.5 h-3.5" /> ダウンロード
                </Button>
                <Button variant="ghost" size="sm" onClick={handleGenerateOgp} disabled={generatingOgp} className="border-white/20 text-white/50">
                  <RefreshCw className={`w-3.5 h-3.5 ${generatingOgp ? 'animate-spin' : ''}`} /> 再生成
                </Button>
              </div>
            </>
          ) : (
            <div className="text-center py-6 space-y-4">
              <Button size="sm" onClick={handleGenerateOgp} disabled={generatingOgp || !heroUrl}>
                {generatingOgp ? (
                  <><RefreshCw className="w-3.5 h-3.5 animate-spin" /> 生成中...</>
                ) : (
                  <><Globe className="w-3.5 h-3.5" /> OGP画像を生成</>
                )}
              </Button>
            </div>
          )}
        </div>
      </div>

      {/* ── キャプション + ハッシュタグ ── */}
      <div className="border border-white/10">
        <div className="px-5 py-4 border-b border-white/5 flex items-center gap-2">
          <Instagram className="w-4 h-4 text-brand-gold/60" />
          <span className="text-xs tracking-widest text-white/50 uppercase">キャプション + ハッシュタグ</span>
        </div>
        <div className="p-5 space-y-4">
          <textarea
            value={caption}
            onChange={(e) => setCaption(e.target.value)}
            rows={6}
            className="w-full border border-white/20 bg-transparent p-3 text-sm text-white/80 leading-relaxed focus:border-brand-gold focus:outline-none resize-none"
            placeholder="キャプション..."
          />
          <textarea
            value={hashtags}
            onChange={(e) => setHashtags(e.target.value)}
            rows={2}
            className="w-full border border-white/20 bg-transparent p-3 text-sm text-brand-gold/70 focus:border-brand-gold focus:outline-none resize-none"
            placeholder="#HiTopCorp #車名..."
          />
          <div className="flex items-center gap-3 flex-wrap">
            <Button variant="ghost" size="sm" onClick={handleSaveCaption} className="border-white/20 text-white/50">
              {savedCaption ? <><Check className="w-3.5 h-3.5" /> 保存済み</> : '保存'}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void copyCaption()}
              disabled={refreshingSns}
              className="border-white/20 text-white/50"
            >
              <Copy className="w-3.5 h-3.5" /> {copied === 'caption' ? 'コピー済み' : 'コピー'}
            </Button>
          </div>
          {copyNotice && <p className="text-xs text-amber-300">{copyNotice}</p>}
        </div>
      </div>

      {/* ── 投稿手順 ── */}
      <div className="border border-brand-gold/10 bg-brand-gold/3 p-5 space-y-3">
        <p className="text-xs tracking-widest text-brand-gold/50 uppercase">投稿手順</p>
        <ol className="space-y-1.5 text-xs text-white/40 leading-relaxed list-decimal list-inside">
          <li>リール動画をダウンロード</li>
          <li>Instagramでリール投稿</li>
          <li>リールナレーション音声を動画に重ねる</li>
          <li>キャプションを貼り付け</li>
          <li>同じ動画をストーリーズにも投稿</li>
          <li>ストーリーズにリンクスタンプでLP URLを貼る</li>
        </ol>
        {vehicle.status === 'published' && (
          <p className="text-xs text-brand-gold/40 pt-2 border-t border-brand-gold/10">
            LP URL: {LP_PUBLIC_LABEL}/{vehicle.slug}
          </p>
        )}
      </div>
    </div>
  )
}

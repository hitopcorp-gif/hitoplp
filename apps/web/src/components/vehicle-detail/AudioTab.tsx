import { useEffect, useRef, useState } from 'react'
import { doc, updateDoc, serverTimestamp } from 'firebase/firestore'
import { motion, AnimatePresence } from 'framer-motion'
import { Volume2 } from 'lucide-react'
import { db } from '@/lib/firebase'
import { VEHICLES } from '@/lib/collections'
import { synthesizeAudio } from '@/lib/stock-api'
import { useAdminAudio } from '@/components/vehicle-detail/useAdminAudio'
import { Button } from '@/components/ui/button'
import type { GeneratedContent } from '@/types'

// 音声タブ。再生成は今の1操作のまま。金額の無い原稿なら公開ページの音声もその場で新しくなり、
// 金額を含む原稿なら公開ページの音声は変えずに1行出す（確かめは Worker が自動で行う）

export function AudioTab({
  vehicleId,
  slug,
  content,
  audioUrl,
  onContentChange,
  onAudioUrlChange,
}: {
  vehicleId: string
  slug: string
  content: GeneratedContent
  audioUrl?: string
  onContentChange: (narrationText: string) => void
  onAudioUrlChange: (url: string, audioKey: string) => void
}) {
  const [localText, setLocalText] = useState(content.narrationText ?? '')
  const [savingText, setSavingText] = useState(false)
  const [savedText, setSavedText] = useState(false)
  const [regenerating, setRegenerating] = useState(false)
  const [regenError, setRegenError] = useState('')
  const [regenOk, setRegenOk] = useState(false)
  const [regenNotice, setRegenNotice] = useState('')
  const audioRef = useRef<HTMLAudioElement>(null)
  const playable = useAdminAudio(audioUrl)

  // Sync if content changes externally
  useEffect(() => {
    setLocalText(content.narrationText ?? '')
  }, [content.narrationText])

  async function handleSaveText() {
    setSavingText(true)
    setSavedText(false)
    try {
      await updateDoc(doc(db, VEHICLES, vehicleId), {
        'generatedContent.narrationText': localText,
        updatedAt: serverTimestamp(),
      })
      onContentChange(localText)
      setSavedText(true)
      setTimeout(() => setSavedText(false), 2500)
    } finally {
      setSavingText(false)
    }
  }

  async function handleRegenerateAudio() {
    if (!localText.trim()) return
    setRegenerating(true)
    setRegenError('')
    setRegenOk(false)
    setRegenNotice('')
    try {
      // Save text first
      await updateDoc(doc(db, VEHICLES, vehicleId), {
        'generatedContent.narrationText': localText,
        updatedAt: serverTimestamp(),
      })
      onContentChange(localText)

      // 毎回新しい名前で保存される。公開ページに効いたかどうかは Worker が返す
      const r = await synthesizeAudio(localText, slug, 'lp', vehicleId)
      await updateDoc(doc(db, VEHICLES, vehicleId), { audioUrl: r.audioUrl, audioKey: r.audioKey })
      onAudioUrlChange(r.audioUrl, r.audioKey)
      setRegenNotice(r.notice ?? '')
      setRegenOk(true)
      setTimeout(() => setRegenOk(false), 3000)

      // Force reload audio element
      if (audioRef.current) {
        audioRef.current.load()
      }
    } catch (e) {
      setRegenError(e instanceof Error ? e.message : '音声生成に失敗しました')
    } finally {
      setRegenerating(false)
    }
  }

  const textChanged = localText !== (content.narrationText ?? '')

  return (
    <div className="max-w-2xl space-y-8">
      {/* Current audio player */}
      <div className="border border-white/10 p-6 space-y-4">
        <p className="text-xs tracking-widest text-white/40 uppercase flex items-center gap-2">
          <Volume2 className="w-3.5 h-3.5" />
          現在の音声
        </p>
        {audioUrl ? (
          playable ? (
            <audio ref={audioRef} controls className="w-full" key={playable}>
              <source src={playable} type="audio/mpeg" />
            </audio>
          ) : <p className="text-sm text-white/30">音声を読み込んでいます...</p>
        ) : (
          <p className="text-sm text-white/30">音声がまだ生成されていません。下のテキストを確認して「音声を再生成」してください。</p>
        )}
      </div>

      {/* Narration text editor */}
      <div className="border border-white/10 p-6 space-y-4">
        <p className="text-xs tracking-widest text-white/40 uppercase">ナレーション原稿</p>
        <p className="text-xs text-white/30">
          ElevenLabs音声タグ対応（[calm], [whispers], [pause 1.5s] など）。編集後「テキスト保存」でFirestoreに保存。「音声を再生成」でTTS再実行。
        </p>
        <textarea
          value={localText}
          onChange={(e) => setLocalText(e.target.value)}
          rows={14}
          className="w-full border border-white/20 bg-transparent p-4 text-sm text-white/80 leading-relaxed focus:border-brand-gold focus:outline-none resize-none font-mono"
          placeholder="ナレーションテキストがありません..."
        />

        <div className="flex items-center gap-3">
          <Button
            variant="ghost"
            size="sm"
            onClick={handleSaveText}
            disabled={savingText || !textChanged}
            className="border-white/20 text-white/60 hover:text-white"
          >
            {savingText ? '保存中...' : savedText ? '✓ 保存済み' : 'テキスト保存'}
          </Button>
          <Button
            size="sm"
            onClick={handleRegenerateAudio}
            disabled={regenerating || !localText.trim()}
          >
            <Volume2 className={`w-4 h-4 ${regenerating ? 'animate-pulse' : ''}`} />
            {regenerating ? '生成中...' : '音声を再生成'}
          </Button>
        </div>

        {/* Audio generation progress */}
        <AnimatePresence>
          {regenerating && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              className="overflow-hidden"
            >
              <div className="border border-brand-gold/20 bg-brand-gold/5 p-5 flex items-center gap-4">
                <div className="relative w-10 h-10 shrink-0">
                  <motion.div
                    className="absolute inset-0 rounded-full border-2 border-transparent border-t-brand-gold"
                    animate={{ rotate: 360 }}
                    transition={{ duration: 1, repeat: Infinity, ease: 'linear' }}
                  />
                  <div className="absolute inset-0 flex items-center justify-center">
                    <Volume2 className="w-4 h-4 text-brand-gold" />
                  </div>
                </div>
                <div className="flex-1 space-y-2">
                  <p className="text-sm text-white/70">ElevenLabsで音声を生成しています...</p>
                  <div className="h-0.5 bg-white/10 rounded-full overflow-hidden">
                    <motion.div
                      className="h-full bg-brand-gold/60"
                      initial={{ width: '5%' }}
                      animate={{ width: ['5%', '60%', '80%', '90%'] }}
                      transition={{ duration: 25, times: [0, 0.3, 0.7, 1], ease: 'easeOut' }}
                    />
                  </div>
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {regenError && (
          <p className="text-xs text-red-400 border border-red-900/40 bg-red-900/10 px-3 py-2">{regenError}</p>
        )}
        <AnimatePresence>
          {regenOk && (
            <motion.p
              initial={{ opacity: 0, y: -8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              className="text-xs text-brand-gold border border-brand-gold/30 bg-brand-gold/5 px-3 py-2"
            >
              音声を再生成しました。
            </motion.p>
          )}
        </AnimatePresence>
        {regenNotice && (
          <p className="text-xs text-amber-300 border border-amber-900/40 bg-amber-900/10 px-3 py-2">{regenNotice}</p>
        )}
      </div>

      <p className="text-xs text-white/20 leading-relaxed">
        ※ 再生成した音声は、公開中・売約のページにもそのまま反映されます（LPの再公開は不要です）。
      </p>
    </div>
  )
}
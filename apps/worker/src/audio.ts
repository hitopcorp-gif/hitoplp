import { narrationHasMoney } from './money'
import { setListingAudio } from './listing'
import { isoFromMs } from './jst'
import type { Env } from './env'

// ── 音声（ElevenLabs）──
// 毎回新しい名前 audio/{slug}/{日時}-{乱数}.mp3 に保存する（上書きしない）。
// 原稿に金額の表記が無い時だけ R2 の印（moneyFree）を付け、その車の一覧の行の audioKey を裏で差し替える。
// 公開ページは行の audioKey の音声だけを使う（routes-public.ts）。

export const MONEY_NOTICE = '金額を読んでいるので公開ページの音声は変えていません'

function stamp(ms: number): string {
  return isoFromMs(ms).replace(/[-:TZ.]/g, '').slice(0, 14) // UTC の YYYYMMDDHHMMSS
}

export function newAudioKey(slug: string, kind: 'lp' | 'reel', ms: number): string {
  const rand = Math.random().toString(36).slice(2, 10).padEnd(4, '0')
  return `audio/${slug}/${kind === 'reel' ? 'reel-' : ''}${stamp(ms)}-${rand}.mp3`
}

export async function synthesize(env: Env, text: string): Promise<ArrayBuffer | null> {
  if (!env.ELEVENLABS_API_KEY || !env.ELEVENLABS_VOICE_ID) return null
  const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${env.ELEVENLABS_VOICE_ID}`, {
    method: 'POST',
    headers: { 'xi-api-key': env.ELEVENLABS_API_KEY, 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
    body: JSON.stringify({
      text,
      model_id: 'eleven_v3',
      language_code: 'ja',
      voice_settings: { stability: 0.6, similarity_boost: 0.8, style: 0.4 },
    }),
  })
  if (!res.ok) {
    console.error('ElevenLabs error:', res.status, await res.text())
    return null
  }
  return res.arrayBuffer()
}

export type SavedAudio = { audioKey: string; moneyFree: boolean }

export async function saveAudio(env: Env, slug: string, kind: 'lp' | 'reel', text: string, audio: ArrayBuffer, ms: number): Promise<SavedAudio> {
  const audioKey = newAudioKey(slug, kind, ms)
  const moneyFree = !narrationHasMoney(text)
  await env.IMAGES.put(audioKey, audio, {
    httpMetadata: { contentType: 'audio/mpeg' },
    customMetadata: moneyFree && kind === 'lp' ? { moneyFree: '1' } : {},
  })
  return { audioKey, moneyFree }
}

// 公開ページの音声として使ってよいか（自動の確かめに通った LP 用の音声だけ）
export async function isPublishableAudio(bucket: R2Bucket, slug: string, key: string): Promise<boolean> {
  if (!key.startsWith(`audio/${slug}/`) || key.startsWith(`audio/${slug}/reel-`)) return false
  const head = await bucket.head(key)
  return head?.customMetadata?.moneyFree === '1'
}

// 再生成した音声を公開中・売約・下書きの行へ反映する（行が無い車は公開の時に付く）
export async function applyAudioToListing(env: Env, slug: string, vehicleId: string | null, saved: SavedAudio, ms: number): Promise<boolean> {
  if (!saved.moneyFree) return false
  return setListingAudio(env.IMAGES, slug, vehicleId, saved.audioKey, isoFromMs(ms))
}

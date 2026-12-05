import { doc, serverTimestamp, updateDoc } from 'firebase/firestore'
import { db } from '@/lib/firebase'
import { VEHICLES } from '@/lib/collections'
import { apiFetch } from './api'
import type { CarBasicInfo, Vehicle } from '@/types'

// SNS 素材の投稿文。価格を渡さずに作った文（generatedContent.snsPriceFree）だけをコピー・音声に使う。
// 新版より前に作った投稿文は、コピー・リール音声のボタンを押した時に、価格を渡さずに作り直してから使う（ボタン操作は今のまま）。

export type SnsTexts = { caption: string; hashtags: string; reelNarration: string }

async function generateSnsTexts(b: CarBasicInfo): Promise<{ igCaption: string; igHashtags: string; tweetText: string; reelNarration: string }> {
  // 価格・旧い投稿文は材料に渡さない
  const prompt = `
━━ 車両データ ━━
車名: ${b.name}
年式: ${b.year}年
走行距離: ${b.mileage}
ミッション: ${b.transmission}
駆動方式: ${b.drive}
エンジン: ${b.engine}
（価格は在庫ページの価格欄にだけ出すので、投稿文・ナレーションに金額を書かないこと）

以下のJSON形式で出力してください（他のテキスト不要）：
{
  "igCaption": "（Instagram投稿文。300文字以内。改行OK。金額は書かない）",
  "igHashtags": "（ハッシュタグ5個以内。車種名、ブランド名、#HiTopCorp を優先）",
  "tweetText": "（140文字以内。金額は書かない）",
  "reelNarration": "（15秒リール用ナレーション。本文60〜70文字以内。冒頭は [confident]、締めは [pause 1s][calm] で「ハイトップコーポレーション」「マイ パッション イズ ワン コード」。数字はカタカナ読み。金額は書かない）"
}
`
  const resp = await apiFetch('/api/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt, carName: b.name }),
  })
  if (!resp.ok) throw new Error('投稿文を作り直せませんでした。もう一度お試しください。')
  return (await resp.json()) as { igCaption: string; igHashtags: string; tweetText: string; reelNarration: string }
}

// 価格なしで作った投稿文なら null（そのまま使う）。旧い投稿文なら作り直して保存し、新しい文を返す
export async function refreshLegacySns(vehicle: Vehicle): Promise<SnsTexts | null> {
  if (vehicle.generatedContent?.snsPriceFree) return null
  const t = await generateSnsTexts(vehicle.basicInfo)
  await updateDoc(doc(db, VEHICLES, vehicle.id), {
    'generatedContent.igCaption': t.igCaption,
    'generatedContent.igHashtags': t.igHashtags,
    'generatedContent.tweetText': t.tweetText,
    'generatedContent.reelNarration': t.reelNarration,
    'generatedContent.snsPriceFree': true,
    caption: t.igCaption,
    hashtags: t.igHashtags,
    reelNarration: t.reelNarration,
    updatedAt: serverTimestamp(),
  })
  return { caption: t.igCaption, hashtags: t.igHashtags, reelNarration: t.reelNarration }
}

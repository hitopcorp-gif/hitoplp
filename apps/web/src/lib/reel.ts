import { apiFetch, uploadObject } from './api'

// fal.ai の生成は Worker（/api/fal/...）に頼む。fal.ai の鍵は Worker にだけ置き、このプログラムには入れない。
// 指示文・モデルも Worker 側（apps/worker/src/fal.ts）で決まっている。
type FalKind = 'vertical' | 'reel'
type FalStatus = { status: 'IN_QUEUE' | 'IN_PROGRESS'; queuePosition?: number } | { status: 'COMPLETED'; url: string }

const POLL_MS = 5000
const TIMEOUT_MS = 20 * 60 * 1000

async function errorText(res: Response, label: string): Promise<string> {
  const raw = await res.text().catch(() => '')
  let detail = raw
  try {
    detail = (JSON.parse(raw) as { error?: string }).error ?? raw
  } catch { /* 文字のまま */ }
  return `${label}（${res.status}）: ${detail}`.trim()
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export async function runFal(kind: FalKind, imageUrl: string, onWaiting?: (status: FalStatus) => void): Promise<string> {
  const res = await apiFetch(`/api/fal/${kind}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ imageUrl }),
  })
  if (!res.ok) throw new Error(await errorText(res, 'fal.ai への依頼に失敗しました'))
  const { requestId } = await res.json() as { requestId: string }

  const started = Date.now()
  for (;;) {
    await sleep(POLL_MS)
    const st = await apiFetch(`/api/fal/${kind}/${requestId}`)
    if (!st.ok) throw new Error(await errorText(st, 'fal.ai の生成に失敗しました'))
    const status = await st.json() as FalStatus
    if (status.status === 'COMPLETED') return status.url
    onWaiting?.(status)
    if (Date.now() - started > TIMEOUT_MS) throw new Error('fal.ai の生成が20分たっても終わりません')
  }
}

// fal.ai で生成できたが R2 への保存がまだの成果物（入力ごと）。
// 保存だけ失敗した時に、やり直しで生成から繰り返して料金が二重にかからないようにする（このタブを開いている間だけ）
const unsavedOutputs = new Map<string, string>()

async function generateOnce(cacheKey: string, generate: () => Promise<string>): Promise<string> {
  const cached = unsavedOutputs.get(cacheKey)
  if (cached) return cached
  const url = await generate()
  unsavedOutputs.set(cacheKey, url)
  return url
}

// 「作り直し」の時は、保存できていない成果物も使わずに生成し直す
export function forgetUnsavedReelOutputs(slug: string): void {
  for (const key of [...unsavedOutputs.keys()]) {
    if (key.startsWith(`vertical:${slug}:`) || key.startsWith(`reel:${slug}:`)) unsavedOutputs.delete(key)
  }
}

// 生成物を R2 へ保存する。成功したら覚えていた成果物を忘れる。
// 生成物を取得できない時（期限切れ等）も忘れて、次のやり直しでは生成し直す
async function saveOutput(cacheKey: string, outputUrl: string, key: string, contentType: string): Promise<string> {
  const res = await fetch(outputUrl)
  if (!res.ok) {
    unsavedOutputs.delete(cacheKey)
    throw new Error(`生成物の取得に失敗しました: ${res.status}`)
  }
  const { url } = await uploadObject(key, await res.arrayBuffer(), contentType)
  unsavedOutputs.delete(cacheKey)
  return url
}

/**
 * Step 1: 横長ヒーロー写真 → 縦長9:16画像に背景拡張
 * fal.ai Nano Banana Pro を使用（Worker 経由）
 */
export async function generateVerticalImage(
  imageUrl: string,
  slug: string,
  onProgress?: (phase: string) => void,
): Promise<string> {
  onProgress?.('縦長画像を生成中...')

  const cacheKey = `vertical:${slug}:${imageUrl}`
  const outputUrl = await generateOnce(cacheKey, () => runFal('vertical', imageUrl))

  // R2に保存（中身が PNG でも Worker が実際の形式で保存する）
  onProgress?.('縦長画像を保存中...')
  return saveOutput(cacheKey, outputUrl, `sns/vertical/${slug}.jpg`, 'image/jpeg')
}

/**
 * Step 2: 縦長画像 → 15秒リール動画（2カット構成）
 * fal.ai Kling 2.5 Turbo Pro を使用（Worker 経由）
 * カット1: 8秒 オービット（車の周りを回る）
 * カット2: 7秒 ズームイン（フロント詳細に寄る）
 */
export async function generateReelVideo(
  verticalImageUrl: string,
  slug: string,
  onProgress?: (phase: string) => void,
): Promise<string> {
  onProgress?.('リール動画を生成中（5〜10分）...')

  const cacheKey = `reel:${slug}:${verticalImageUrl}`
  const outputUrl = await generateOnce(cacheKey, () => runFal('reel', verticalImageUrl))

  // R2に保存
  onProgress?.('リール動画を保存中...')
  return saveOutput(cacheKey, outputUrl, `sns/reel/${slug}.mp4`, 'video/mp4')
}

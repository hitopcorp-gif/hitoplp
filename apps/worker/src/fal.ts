// ── fal.ai（SNS用の縦長画像・リール動画）の中継ぎ ──
// fal.ai の鍵は Worker の secret（FAL_KEY）にだけ置く。管理画面のプログラムには入れない
// （以前は VITE_FAL_KEY として画面のプログラムに入っており、誰でも取り出せた）。
// 画面からは「種類」と「元の画像」だけを受け取り、モデル・指示文はここで決める（鍵を好きな生成に使わせない）。

export type FalKind = 'vertical' | 'reel'

const VERTICAL_PROMPT = `Extend this image vertically to 9:16 aspect ratio (1080x1920). High quality, photorealistic, sharp details.

Rules:
- Do NOT crop, resize, or modify the car in any way
- Do NOT add any text or watermark
- Keep the existing "HitopCorp" logo and shield on the wall, but reposition it: place it centered horizontally, near the top of the image, and make it approximately 20% larger than the original
- Only extend the background upward and downward
- Keep the exact same studio background color, lighting, and floor reflection
- The car must remain fully visible with no parts cut off
- Center the car vertically in the final image
- Maintain sharp edges, reflections, and fine details of the original image`

const REEL_PROMPT = 'Cinematic luxury car showcase. The car is parked in a showroom, engine off. First half: slow camera orbit around the car showing the full body and studio environment. Second half: camera smoothly zooms in toward the front, focusing on headlights, grille and badge details. Keep the wall-mounted logo and shield sign visible throughout. Premium studio lighting with sharp reflections on bodywork. High detail, photorealistic, 4K quality. No text, no people, no watermarks.'

const REEL_NEGATIVE = 'blur, distort, low quality, text, watermark, people, cartoon, anime, drawing, spinning wheels, rotating wheels, driving, moving car'

type FalModel = {
  endpoint: string // 依頼を出す先
  app: string      // 状態・結果を聞く先（fal.ai の決まりで、末尾の枝を除いた名前）
  input: (imageUrl: string) => Record<string, unknown>
  output: (result: unknown) => string | undefined
}

export const FAL_MODELS: Record<FalKind, FalModel> = {
  vertical: {
    endpoint: 'fal-ai/nano-banana-pro/edit',
    app: 'fal-ai/nano-banana-pro',
    input: (imageUrl) => ({ image_urls: [imageUrl], aspect_ratio: '9:16', prompt: VERTICAL_PROMPT }),
    output: (r) => (r as { images?: Array<{ url?: string }> })?.images?.[0]?.url,
  },
  reel: {
    endpoint: 'fal-ai/kling-video/v2.5-turbo/pro/image-to-video',
    app: 'fal-ai/kling-video',
    input: (imageUrl) => ({
      prompt: REEL_PROMPT,
      image_url: imageUrl,
      duration: '10',
      negative_prompt: REEL_NEGATIVE,
      aspect_ratio: '9:16',
    }),
    output: (r) => (r as { video?: { url?: string } })?.video?.url,
  },
}

const QUEUE = 'https://queue.fal.run'
const REQUEST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isFalKind(v: string): v is FalKind {
  return v === 'vertical' || v === 'reel'
}

export function isFalRequestId(v: string): boolean {
  return REQUEST_ID.test(v)
}

// 元の画像は、この Worker が配っている画像（/api/image/...）だけを受け付ける
export function isOwnImageUrl(raw: unknown, ownOrigins: string[]): raw is string {
  if (typeof raw !== 'string' || raw.length > 2000) return false
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    return false
  }
  return u.protocol === 'https:' && ownOrigins.includes(u.origin) && u.pathname.startsWith('/api/image/')
}

export class FalError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

async function falFetch(key: string, url: string, init: RequestInit = {}): Promise<unknown> {
  const headers = new Headers(init.headers)
  headers.set('Authorization', `Key ${key}`)
  if (init.body) headers.set('content-type', 'application/json')
  const res = await fetch(url, { ...init, headers })
  const text = await res.text()
  if (!res.ok) {
    // fal.ai の返事の中身をそのまま返す（以前は画面に「失敗」としか出ず、原因が分からなかった）
    throw new FalError(res.status, `fal.ai ${res.status}: ${text.slice(0, 500)}`)
  }
  try {
    return JSON.parse(text)
  } catch {
    throw new FalError(502, `fal.ai の返事を読めません: ${text.slice(0, 200)}`)
  }
}

export async function submitFal(key: string, kind: FalKind, imageUrl: string): Promise<string> {
  const model = FAL_MODELS[kind]
  const data = await falFetch(key, `${QUEUE}/${model.endpoint}`, {
    method: 'POST',
    body: JSON.stringify(model.input(imageUrl)),
  }) as { request_id?: string }
  if (!data.request_id || !isFalRequestId(data.request_id)) {
    throw new FalError(502, 'fal.ai から受付番号が返りませんでした')
  }
  return data.request_id
}

export type FalStatus =
  | { status: 'IN_QUEUE' | 'IN_PROGRESS'; queuePosition?: number }
  | { status: 'COMPLETED'; url: string }

export async function checkFal(key: string, kind: FalKind, requestId: string): Promise<FalStatus> {
  const model = FAL_MODELS[kind]
  const base = `${QUEUE}/${model.app}/requests/${requestId}`
  const st = await falFetch(key, `${base}/status`) as { status?: string; queue_position?: number }
  if (st.status === 'IN_QUEUE' || st.status === 'IN_PROGRESS') {
    return { status: st.status, queuePosition: st.queue_position }
  }
  if (st.status !== 'COMPLETED') throw new FalError(502, `fal.ai の状態が想定外です: ${String(st.status)}`)
  // 生成に失敗した時は、結果を取りに行くと fal.ai がエラーの中身を返す（FalError になる）
  const result = await falFetch(key, base)
  const url = model.output(result)
  if (!url) throw new FalError(502, `fal.ai の結果に出力がありません: ${JSON.stringify(result).slice(0, 300)}`)
  return { status: 'COMPLETED', url }
}

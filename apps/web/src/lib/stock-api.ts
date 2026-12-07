import { apiFetch, API_BASE } from './api'

// 在庫の一覧（lp/v2/index.json）・価格（lp/pricing.json）・分類・音声の窓口。どれも Worker が読み書きする

export type ListingStatus = 'published' | 'sold' | 'draft' | 'archived'

export type ListingState = {
  listingVersion: number
  status: ListingStatus | null
  vehicleId?: string
  audioKey?: string | null
  notice?: string | null
  pricingVersion?: number | null // 価格の版（まだ無ければ 0、価格ファイルが壊れていれば null、一時的に読めなければ無し）
}

export type PublishedSpec = {
  name: string
  year: number
  mileage: string
  shaken: string
  hasRepairHistory: boolean
  transmission?: string
  drive?: string
  engine?: string
}

export type ListingChange = {
  slug: string
  vehicleId: string
  expectedVersion: number
  expectedEditRev?: number // 公開・売約では必須
  expectedPricingVersion?: number | null // 公開・売約では必須
  status: ListingStatus
  htmlKey?: string
  entry?: { name: string; nameJa: string; year: number; heroUrl: string }
  publishedSpec?: PublishedSpec
  audioKey?: string
  republish?: boolean // 公開中のまま書き出し直す（公開中でなければ Worker が 409）
}

// 断られた時の文（409 は「読み直してください」の1文をそのまま出す）
export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
  }
}

async function fail(res: Response, label: string): Promise<never> {
  const text = await res.text().catch(() => '')
  let message = ''
  try {
    const j = JSON.parse(text) as { error?: unknown }
    if (typeof j.error === 'string') message = j.error
  } catch {
    message = text.slice(0, 200)
  }
  throw new ApiError(res.status === 409 || res.status === 503 ? message || label : `${label}: ${res.status} ${message}`.trim(), res.status)
}

async function json<T>(res: Response, label: string): Promise<T> {
  if (!res.ok) await fail(res, label)
  return res.json() as Promise<T>
}

const send = (path: string, method: string, body: unknown) =>
  apiFetch(path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

export async function getListingState(slug: string): Promise<ListingState> {
  return json<ListingState>(await apiFetch(`/api/lp-index/${encodeURIComponent(slug)}`), '公開状態を読めませんでした')
}

export async function updateListing(ch: ListingChange): Promise<{ listingVersion: number; status: ListingStatus; notice: string | null }> {
  return json(await send('/api/lp-index', 'POST', ch), '公開一覧の更新に失敗')
}

// ── 価格欄 ──
export type AdItems = {
  firstRegistration: string // YYYY-MM
  inspection: 'with' | 'without' | ''
  warranty: { has: boolean; period: string; distance: string } // 保証期間・保証走行距離
  recycle: 'deposited' | 'not_deposited' | ''
  color: string
  chassisLast3: string
  meter: { exchanged: boolean; before: string; after: string } // メーター交換（交換前・交換後の距離）
}

export type PricingInput = {
  totalPriceYen: number | null
  bodyPriceYen: number | null
  registrationTiming: string // "current" か "YYYY-MM"
  registrationRegion: string
  deliveryTerms: string
  isAsk: boolean
  adItems: AdItems
  annualAutoTaxYen?: number | null // 自動車税の年額（MONTHLY_FEES=on の時だけ使う）
}

export type PricingEntry = PricingInput & { vehicleId: string; version: number; updatedAt: string }

export async function getPricing(slug: string): Promise<{ entry: PricingEntry | null; monthlyFees: boolean }> {
  const r = await json<{ pricing: PricingEntry | null; monthlyFees?: boolean }>(await apiFetch(`/api/pricing/${encodeURIComponent(slug)}`), '価格を読めませんでした')
  return { entry: r.pricing, monthlyFees: r.monthlyFees === true }
}

export async function savePricing(
  slug: string,
  input: PricingInput & { vehicleId: string },
  expectedVersion: number,
  currentSpec: PublishedSpec, // 公開の時と同じ関数（specOf）で基本情報から作る
): Promise<{ entry: PricingEntry; shown: boolean | null }> {
  const r = await json<{ pricing: PricingEntry; shown?: boolean | null }>(
    await send(`/api/pricing/${encodeURIComponent(slug)}`, 'PUT', { ...input, expectedVersion, currentSpec }),
    '価格を保存できませんでした',
  )
  return { entry: r.pricing, shown: r.shown ?? null }
}

// ── 分類（自動で振り分け、必要な時だけ手で直す）──
export const CATEGORY_LABELS: Record<string, string> = {
  american: 'アメ車', european: '欧州車', vintage: 'ヴィンテージ',
}

export async function getCategories(slug: string): Promise<{ categories: string[]; manual: boolean }> {
  return json(await apiFetch(`/api/categories/${encodeURIComponent(slug)}`), '分類を読めませんでした')
}

export async function setCategories(slug: string, vehicleId: string, categories: string[]): Promise<string[]> {
  const r = await json<{ categories: string[] }>(await send(`/api/categories/${encodeURIComponent(slug)}`, 'PUT', { vehicleId, categories }), '分類を保存できませんでした')
  return r.categories
}

// ── 音声 ──
export type TtsResult = { audioKey: string; audioUrl: string; publicApplied: boolean; notice: string | null }

export async function synthesizeAudio(text: string, slug: string, kind: 'lp' | 'reel', vehicleId: string): Promise<TtsResult> {
  return json(await send('/api/tts', 'POST', { text, slug, kind, vehicleId }), '音声を作れませんでした')
}

// 担当者用の試聴・ダウンロード（ログインが要るので blob の URL にして渡す）
export async function adminAudioBlobUrl(audioKeyOrUrl: string): Promise<string> {
  const key = audioKeyFrom(audioKeyOrUrl)
  if (!key) return audioKeyOrUrl
  const res = await apiFetch(`/api/admin/audio/${key}`)
  if (!res.ok) await fail(res, '音声を読めませんでした')
  return URL.createObjectURL(await res.blob())
}

// 保存済みの音声の住所（旧 /api/image/audio/… も新 /api/admin/audio/… も）から鍵を取り出す
export function audioKeyFrom(urlOrKey: string): string | null {
  if (/^audio\/[A-Za-z0-9/-]+\.mp3$/.test(urlOrKey)) return urlOrKey
  const m = /\/api\/(?:image|admin\/audio)\/(audio\/[A-Za-z0-9/-]+\.mp3)$/.exec(urlOrKey)
  return m ? m[1] : null
}

// ── SNS 素材のコピー（金額を外す）──
export async function stripPriceForSns(text: string): Promise<string> {
  const r = await json<{ text: string }>(await send('/api/sns/strip-price', 'POST', { text }), '投稿文を整えられませんでした')
  return r.text
}

// ── 社長だけの操作 ──
export async function isOwner(): Promise<boolean> {
  const res = await apiFetch('/api/admin/owner')
  return res.ok
}

// 片付けた車を戻す（社長だけ）。公開先の一覧を下書きに戻してから、車両データの印を外す
export async function restoreVehicle(slug: string, vehicleId: string): Promise<void> {
  const res = await send(`/api/admin/vehicle/${encodeURIComponent(slug)}/restore`, 'POST', { vehicleId })
  if (!res.ok) await fail(res, '戻せませんでした')
}

export async function purgeVehicle(slug: string, vehicleId: string): Promise<void> {
  const res = await apiFetch(`/api/admin/vehicle/${encodeURIComponent(slug)}?vehicleId=${encodeURIComponent(vehicleId)}`, { method: 'DELETE' })
  if (!res.ok) await fail(res, '完全な削除に失敗')
}

export const ADMIN_AUDIO_BASE = `${API_BASE}/api/admin/audio/`

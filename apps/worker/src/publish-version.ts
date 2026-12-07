import { ConflictError, JsonUnreadableError } from './r2-json'
import { readPricing, type PricingDoc } from './pricing'
import type { Env } from './env'

// ── 公開・売約の前の、版の確かめ ──
// 公開は、画面が読んだ車両データ（Firestore）から作った本文を書き出す。画面が読んだ後に、ほかの人や道具が
// 車両データか価格を直していたら、古い中身を出さずに 409 で断る。
// 車両データの版は編集番号 editRev（中身を直す側が、書くたびに1増やす約束）、価格の版は lp/pricing.json の version。

export const EDITED_ELSEWHERE_MESSAGE = 'ほかで直されました。読み直してください。'
const VEHICLES = 'vehiclesV2' // 管理画面の lib/collections.ts と同じ
const FIRESTORE_TIMEOUT_MS = 10_000

// 画面が読んだ版。pricingVersion の null は「価格ファイルを読めなかった」（価格が読めないだけでは売約などを止めない）
export type SeenVersions = { editRev: number; pricingVersion: number | null }

const isVersion = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0

// 版が付いていない・形が違う時は null（古い画面。呼び出し側が 409 で断る）
export function parseSeenVersions(b: Record<string, unknown>): SeenVersions | null {
  const { expectedEditRev: editRev, expectedPricingVersion: pricingVersion } = b
  if (!isVersion(editRev) || (pricingVersion !== null && !isVersion(pricingVersion))) return null
  return { editRev, pricingVersion }
}

// その車の価格の版（まだ無ければ 0、価格ファイルを読めなければ null）。読み込みの窓口と公開の確かめで同じ式を使う
export const pricingVersionOf = (pricing: PricingDoc | null, slug: string): number | null => (pricing ? pricing.bySlug[slug]?.version ?? 0 : null)

export async function readPricingVersion(bucket: R2Bucket, slug: string): Promise<number | null> {
  return pricingVersionOf((await readPricing(bucket).catch(() => null))?.doc ?? null, slug)
}

// 押した人のログインで読む（Worker は Firestore の鍵を持たない。読めるかどうかは firestore.rules が決める）
async function readEditRev(projectId: string, authorization: string, vehicleId: string): Promise<number> {
  const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/${VEHICLES}/${encodeURIComponent(vehicleId)}?mask.fieldPaths=editRev`
  const unreadable = (why: string) => {
    console.error('vehicle version unreadable:', why)
    return new JsonUnreadableError('車両データを確かめられないので、公開していません。少し待ってやり直してください。')
  }
  let status: number
  let body: { name?: unknown; fields?: { editRev?: { integerValue?: string; doubleValue?: number } } }
  try {
    const res = await fetch(url, { headers: { authorization }, signal: AbortSignal.timeout(FIRESTORE_TIMEOUT_MS) })
    status = res.status
    body = await res.json()
  } catch (e) {
    throw unreadable(String(e))
  }
  if (status === 404) throw new ConflictError('車両データが見つかりません。画面を読み直してください。')
  if (status !== 200 || typeof body.name !== 'string') throw unreadable(`HTTP ${status}`)
  const raw = body.fields?.editRev
  return Number(raw?.integerValue ?? raw?.doubleValue ?? 0) // 番号の無い車は 0（管理画面の lib/vehicle-save.ts と同じ）
}

export async function assertSeenVersions(
  env: Env, authorization: string, target: { slug: string; vehicleId: string }, seen: SeenVersions,
): Promise<void> {
  const [editRev, pricingVersion] = await Promise.all([
    readEditRev(env.FIREBASE_PROJECT_ID, authorization, target.vehicleId),
    readPricingVersion(env.IMAGES, target.slug),
  ])
  if (editRev !== seen.editRev || pricingVersion !== seen.pricingVersion) throw new ConflictError(EDITED_ELSEWHERE_MESSAGE)
}

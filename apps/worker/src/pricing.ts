import { casUpdate, ConflictError, readJson } from './r2-json'
import type { ListingRow } from './listing'
import { jstParts } from './jst'

// ── 価格の正 lp/pricing.json（Worker だけが読み書きする。公開の窓口からは読めない）──
// 自動車公正取引協議会の中古車の必要表示事項に合わせ、金額・条件・必要表示事項が全部そろった時だけ価格を出す。
// 車名・主な仕様区分・走行距離・車検・修復歴は、一覧の行の publishedSpec（本文の仕様欄と同じ値）から出す。

export const PRICING_KEY = 'lp/pricing.json'

export type AdItems = {
  firstRegistration: string                     // 初度登録年月 YYYY-MM（年式を流用しない）
  inspection: 'with' | 'without' | ''           // 定期点検整備の有無（空は未入力）
  warranty: { has: boolean; period: string; distance: string } // 保証の有無（有なら保証期間・保証走行距離）
  recycle: 'deposited' | 'not_deposited' | ''   // リサイクル料金の預託状況（空は未入力）
  color: string                                 // 塗色
  chassisLast3: string                          // 車台番号の下3桁以上
  meter: { exchanged: boolean; before: string; after: string } // 走行距離計の交換（ありなら交換前・交換後の距離）
}

export type PricingEntry = {
  vehicleId: string
  totalPriceYen: number | null
  bodyPriceYen: number | null
  registrationTiming: string // "current" か "YYYY-MM"
  registrationRegion: string
  deliveryTerms: string
  isAsk: boolean
  adItems: AdItems
  // 自動車税の年額（MONTHLY_FEES=on の時だけ使う。支払総額に含めた未経過分を月ごとに計算し直す）
  annualAutoTaxYen?: number | null
  pricedSpec?: { year: number; hasRepairHistory: boolean } // 価格を保存した時の年式・修復歴
  version: number
  updatedAt: string
  // 総額を計算した月の基準（総額・税額・登録時期が変わった時だけ進む。他の欄だけ直しても総額は変わらない）
  feeBaseAt?: string
}

export type PricingDoc = { version: 1; bySlug: Record<string, PricingEntry>; migrationEpoch?: number }

const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/
const isText = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max
const isYen = (v: unknown): v is number | null =>
  v === null || (typeof v === 'number' && Number.isInteger(v) && v > 0 && v < 10_000_000_000)

function parseAdItems(v: unknown): AdItems | string {
  const a = (v ?? {}) as Record<string, unknown>
  const w = (a.warranty ?? {}) as Record<string, unknown>
  if (!isText(a.firstRegistration, 7) || (a.firstRegistration !== '' && !MONTH.test(a.firstRegistration))) return 'adItems.firstRegistration must be YYYY-MM'
  if (a.inspection !== 'with' && a.inspection !== 'without' && a.inspection !== '') return 'adItems.inspection'
  const m = (a.meter ?? {}) as Record<string, unknown>
  if (typeof w.has !== 'boolean' || !isText(w.period, 100) || !isText(w.distance, 100)) return 'adItems.warranty'
  if (typeof m.exchanged !== 'boolean' || !isText(m.before, 100) || !isText(m.after, 100)) return 'adItems.meter'
  if (a.recycle !== 'deposited' && a.recycle !== 'not_deposited' && a.recycle !== '') return 'adItems.recycle'
  if (!isText(a.color, 60) || !isText(a.chassisLast3, 20)) return 'adItems.color/chassisLast3'
  return {
    firstRegistration: a.firstRegistration,
    inspection: a.inspection as AdItems['inspection'],
    warranty: { has: w.has, period: w.period, distance: w.distance },
    recycle: a.recycle as AdItems['recycle'],
    color: a.color,
    chassisLast3: a.chassisLast3,
    meter: { exchanged: m.exchanged, before: m.before, after: m.after },
  }
}

export type PricingInput = Omit<PricingEntry, 'version' | 'updatedAt' | 'pricedSpec' | 'feeBaseAt'>

// 管理画面から来た値の形を確かめる（欠けは許す＝保存はできるが、そろうまで価格は出ない）
export function parsePricingInput(body: unknown): PricingInput | string {
  if (!body || typeof body !== 'object') return 'body must be an object'
  const b = body as Record<string, unknown>
  if (!isText(b.vehicleId, 128) || b.vehicleId === '') return 'vehicleId required'
  if (!isYen(b.totalPriceYen) || !isYen(b.bodyPriceYen)) return 'totalPriceYen/bodyPriceYen must be positive integers or null'
  if (!isText(b.registrationTiming, 7) || (b.registrationTiming !== 'current' && !MONTH.test(b.registrationTiming))) {
    return 'registrationTiming must be "current" or YYYY-MM'
  }
  if (!isText(b.registrationRegion, 60) || !isText(b.deliveryTerms, 120)) return 'registrationRegion/deliveryTerms'
  if (typeof b.isAsk !== 'boolean') return 'isAsk must be boolean'
  if (b.annualAutoTaxYen !== undefined && !isYen(b.annualAutoTaxYen)) return 'annualAutoTaxYen must be a positive integer or null'
  const adItems = parseAdItems(b.adItems)
  if (typeof adItems === 'string') return adItems
  return {
    vehicleId: b.vehicleId,
    totalPriceYen: b.totalPriceYen,
    bodyPriceYen: b.bodyPriceYen,
    registrationTiming: b.registrationTiming,
    registrationRegion: b.registrationRegion.trim(),
    deliveryTerms: b.deliveryTerms.trim(),
    isAsk: b.isAsk,
    adItems,
    ...(typeof b.annualAutoTaxYen === 'number' ? { annualAutoTaxYen: b.annualAutoTaxYen } : {}),
  }
}

export function parsePricing(raw: unknown): PricingDoc {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('not an object')
  const d = raw as { version?: unknown; bySlug?: unknown; migrationEpoch?: unknown }
  if (d.version !== 1 || !d.bySlug || typeof d.bySlug !== 'object') throw new Error('version/bySlug')
  const bySlug: Record<string, PricingEntry> = {}
  for (const [slug, v] of Object.entries(d.bySlug as Record<string, unknown>)) {
    const input = parsePricingInput(v)
    if (typeof input === 'string') throw new Error(`${slug}: ${input}`)
    const e = v as Record<string, unknown>
    if (typeof e.version !== 'number' || !Number.isInteger(e.version) || typeof e.updatedAt !== 'string') throw new Error(`${slug}: version/updatedAt`)
    const ps = e.pricedSpec as { year?: unknown; hasRepairHistory?: unknown } | undefined
    const pricedSpec = ps && typeof ps.year === 'number' && typeof ps.hasRepairHistory === 'boolean'
      ? { year: ps.year, hasRepairHistory: ps.hasRepairHistory } : undefined
    const feeBaseAt = typeof e.feeBaseAt === 'string' ? e.feeBaseAt : undefined
    bySlug[slug] = { ...input, version: e.version, updatedAt: e.updatedAt, ...(pricedSpec ? { pricedSpec } : {}), ...(feeBaseAt ? { feeBaseAt } : {}) }
  }
  return { version: 1, bySlug, ...(typeof d.migrationEpoch === 'number' ? { migrationEpoch: d.migrationEpoch } : {}) }
}

export const emptyPricing = (): PricingDoc => ({ version: 1, bySlug: {} })

export async function readPricing(bucket: R2Bucket) {
  return readJson(bucket, PRICING_KEY, parsePricing, emptyPricing)
}

export const PRICE_STALE_MESSAGE = '他の画面で価格が更新されました。読み直してください。'

// 価格の保存。読んだ時の version（無ければ 0）と一致する時だけ書いて1増やす
export async function savePricing(
  bucket: R2Bucket,
  slug: string,
  input: PricingInput,
  expectedVersion: number,
  pricedSpec: { year: number; hasRepairHistory: boolean } | undefined,
  rowVehicleId: string | null,
  nowIso: string,
): Promise<PricingEntry> {
  if (rowVehicleId !== null && rowVehicleId !== input.vehicleId) throw new ConflictError('このURLは別の車が使っています。')
  return casUpdate(bucket, {
    key: PRICING_KEY,
    parse: parsePricing,
    empty: emptyPricing,
    guardSlug: slug,
    mutate: (doc) => {
      const cur = doc.bySlug[slug]
      if (cur && cur.vehicleId !== input.vehicleId) throw new ConflictError('このURLは別の車が使っています。')
      if ((cur?.version ?? 0) !== expectedVersion) throw new ConflictError(PRICE_STALE_MESSAGE)
      // 総額・税額・登録時期が前と同じなら、総額を計算した月の基準を引き継ぐ（月をまたいで他の欄だけ直しても公開の総額を変えない）
      const sameFee = cur && cur.totalPriceYen === input.totalPriceYen && (cur.annualAutoTaxYen ?? null) === (input.annualAutoTaxYen ?? null)
        && cur.registrationTiming === input.registrationTiming
      const feeBaseAt = sameFee ? (cur.feeBaseAt ?? cur.updatedAt) : nowIso
      const entry: PricingEntry = { ...input, version: expectedVersion + 1, updatedAt: nowIso, feeBaseAt, ...(pricedSpec ? { pricedSpec } : {}) }
      return { doc: { ...doc, bySlug: { ...doc.bySlug, [slug]: entry } }, result: entry }
    },
  })
}

export type EffectivePrice =
  | { kind: 'valid'; totalYen: number; bodyYen: number; feesYen: number; condition: string; adItems: AdItems }
  | { kind: 'ask' | 'none'; reason: string }

// 保証「あり」は保証期間と保証走行距離を、メーター交換ありは交換前と交換後の距離を、それぞれ別の欄に入れる
// （書き方の判定はしない。欄が空なら価格を出さない）。走行距離の文に「交換」「不明」などがあるのに
// 「メーター交換」を選んでいない時も出さない（安全な側に倒す）
export const METER_DOUBT = /交換|改ざん|不明|疑義|巻き戻|戻し|不動/
export const warrantyComplete = (w: AdItems['warranty']) => !w.has || (w.period.trim() !== '' && w.distance.trim() !== '')
export const meterComplete = (m: AdItems['meter'], mileage: string) =>
  m.exchanged ? m.before.trim() !== '' && m.after.trim() !== '' : !METER_DOUBT.test(mileage)
// 主な仕様区分（エンジン・変速機・駆動方式のどれか）
export const hasSpecClass = (spec: { engine?: string; transmission?: string; drive?: string }) =>
  [spec.engine, spec.transmission, spec.drive].some((v) => (v ?? '').trim() !== '')

export function adItemsComplete(a: AdItems): boolean {
  return MONTH.test(a.firstRegistration) && (a.inspection === 'with' || a.inspection === 'without')
    && warrantyComplete(a.warranty)
    && (a.recycle === 'deposited' || a.recycle === 'not_deposited')
    && a.color.trim() !== '' && /^[A-Za-z0-9]{3,}$/.test(a.chassisLast3.trim())
}

// 自動車税の未経過分（登録した月の翌月から3月まで。月割り・円未満切り捨て）
export function unexpiredAutoTax(annualYen: number, month: number): number {
  const remaining = month <= 3 ? 3 - month : 15 - month
  return Math.floor((annualYen * remaining) / 12)
}

// 配信時に価格を決める。nowMs は呼び出し側が渡す（月の判定は日本時間）。
// monthlyFees（MONTHLY_FEES=on）の時、「当月登録」の総額は保存した月の未経過分を今の月の値に入れ替えて出す
export function effectivePrice(entry: PricingEntry | undefined, row: ListingRow, nowMs: number, monthlyFees = false): EffectivePrice {
  if (!entry) return { kind: 'none', reason: 'no-pricing' }
  if (entry.vehicleId !== row.vehicleId) return { kind: 'none', reason: 'other-vehicle' }
  if (entry.isAsk) return { kind: 'ask', reason: 'ask' }
  const { totalPriceYen: total, bodyPriceYen: body } = entry
  if (total === null || body === null || body > total) return { kind: 'none', reason: 'amount' }
  if (!entry.registrationRegion || !entry.deliveryTerms) return { kind: 'none', reason: 'terms' }
  if (!adItemsComplete(entry.adItems)) return { kind: 'none', reason: 'ad-items' }
  const spec = row.publishedSpec
  if (!spec) return { kind: 'none', reason: 'no-published-spec' }
  // 車名・主な仕様区分・走行距離・車検（publishedSpec から出す必要表示事項）が空なら出さない
  if (!spec.name.trim() || !hasSpecClass(spec) || !spec.mileage.trim() || !spec.shaken.trim()) return { kind: 'none', reason: 'ad-items' }
  if (!meterComplete(entry.adItems.meter, spec.mileage)) return { kind: 'none', reason: 'ad-items' }
  if (entry.pricedSpec && (entry.pricedSpec.year !== spec.year || entry.pricedSpec.hasRepairHistory !== spec.hasRepairHistory)) {
    return { kind: 'none', reason: 'spec-changed' }
  }
  const now = jstParts(nowMs)
  const thisMonth = `${now.year}-${String(now.month).padStart(2, '0')}`
  let timing: string
  let totalYen = total
  if (entry.registrationTiming === 'current') {
    timing = `${now.year}年${now.month}月中に登録`
    if (monthlyFees) {
      const tax = entry.annualAutoTaxYen
      const saved = Date.parse(entry.feeBaseAt ?? entry.updatedAt)
      if (!tax || Number.isNaN(saved)) return { kind: 'none', reason: 'monthly-fee-unknown' }
      totalYen = total - unexpiredAutoTax(tax, jstParts(saved).month) + unexpiredAutoTax(tax, now.month)
      if (totalYen < body) return { kind: 'none', reason: 'monthly-fee-unknown' }
    }
  } else {
    if (entry.registrationTiming < thisMonth) return { kind: 'none', reason: 'expired' }
    const [y, m] = entry.registrationTiming.split('-')
    timing = `${y}年${Number(m)}月中に登録`
  }
  const condition = `税込。保険料・税金・登録費用等を含む。${timing}・${entry.registrationRegion}登録・${entry.deliveryTerms}の場合`
  return { kind: 'valid', totalYen, bodyYen: body, feesYen: totalYen - body, condition, adItems: entry.adItems }
}

// 価格を止めた理由のうち、管理画面に1行出すもの
export function priceStopNotice(entry: PricingEntry | undefined, row: ListingRow): string | null {
  const s = row.publishedSpec
  if (!entry?.pricedSpec || !s || entry.isAsk) return null
  if (entry.pricedSpec.year !== s.year || entry.pricedSpec.hasRepairHistory !== s.hasRepairHistory) {
    return '年式か修復歴が変わったので、価格欄を確かめて保存してください。'
  }
  return null
}

// 完全な削除（社長だけ）で、その車の価格を外す
export async function removePricing(bucket: R2Bucket, slug: string, vehicleId: string): Promise<void> {
  await casUpdate(bucket, {
    key: PRICING_KEY, parse: parsePricing, empty: emptyPricing,
    mutate: (doc) => {
      // 別の車の価格は消さない
      if (!doc.bySlug[slug] || doc.bySlug[slug].vehicleId !== vehicleId) return { doc, result: undefined, write: false }
      const bySlug = { ...doc.bySlug }
      delete bySlug[slug]
      return { doc: { ...doc, bySlug }, result: undefined }
    },
  })
}

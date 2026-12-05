import type { AdItems, PricingEntry, PricingInput } from './stock-api'
import type { CarBasicInfo } from '@/types'

// 価格欄の入力の初期値と、そろっているかの判定（サイトに価格が出るのは全部そろった時だけ。判定の正は Worker）

// 旧「価格」欄の文字（「4,680,000円」「468万円」「468.0万円」）を円の整数に。読めなければ null（初期値の候補に使うだけ）
export function parsePriceYen(text: string | undefined): number | null {
  if (!text) return null
  const t = text.replace(/[,，\s¥￥]/g, '').replace(/[０-９．]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
  let m = /^([0-9]+(?:\.[0-9]+)?)万円?$/.exec(t)
  if (m) return Math.round(Number(m[1]) * 10000)
  m = /^([0-9]+)円?$/.exec(t)
  if (m) {
    const n = Number(m[1])
    return n > 0 ? n : null
  }
  return null
}

export const emptyAdItems = (): AdItems => ({
  firstRegistration: '', inspection: '', warranty: { has: false, detail: '' }, recycle: '', color: '', chassisLast3: '', meterNote: '',
})

// pricing が無い車を開いた時だけ、旧 basicInfo の価格と ASK を初期値に使う
export function initialPricing(entry: PricingEntry | null, basic: CarBasicInfo): PricingInput {
  if (entry) {
    return {
      totalPriceYen: entry.totalPriceYen, bodyPriceYen: entry.bodyPriceYen, registrationTiming: entry.registrationTiming,
      registrationRegion: entry.registrationRegion, deliveryTerms: entry.deliveryTerms, isAsk: entry.isAsk, adItems: entry.adItems,
      ...(entry.annualAutoTaxYen ? { annualAutoTaxYen: entry.annualAutoTaxYen } : {}),
    }
  }
  return {
    totalPriceYen: null,
    bodyPriceYen: basic.isAsk ? null : parsePriceYen(basic.price),
    registrationTiming: 'current',
    registrationRegion: '',
    deliveryTerms: '',
    isAsk: Boolean(basic.isAsk),
    adItems: emptyAdItems(),
  }
}

// まだ入っていない項目の名前（空ならサイトに価格が出る）
// Worker（pricing.ts の warrantyComplete・hasSpecClass）と同じ条件。直す時は両方を直す
// 保証「あり」の内容には、保証期間と保証走行距離の両方が要る（距離は数字＋km 等か「距離無制限」と続けて書いたものだけ）。「半年」も期間
const WARRANTY_PERIOD = /[0-9０-９一二三四五六七八九十百千]\s?(?:年|か月|ヶ月|ケ月|カ月|ヵ月|箇月|月|日|週間)|半年/
const WARRANTY_DISTANCE = /[0-9０-９一二三四五六七八九十百千]\s?(?:km|ｋｍ|Km|KM|キロ|マイル)|距離(?:無制限|制限なし)/
// 走行距離に「メーター交換」「不明」などがあるのに、交換前後の距離（meterNote）が空なら、必要表示事項が欠ける
const METER_DOUBT = /交換|改ざん|不明|疑義|巻き戻|戻し|不動/
// 交換前後の距離の書き方: 距離（数字＋km 等）が2つ以上か、「交換前不明」のように不明と書いてある
const DISTANCE_G = /[0-9０-９][0-9０-９,，.．万]*\s?(?:km|ｋｍ|Km|KM|キロ|マイル)/g
const meterNoteComplete = (note: string) => (note.match(DISTANCE_G)?.length ?? 0) >= 2 || /不明/.test(note)
const warrantyComplete = (detail: string) => WARRANTY_PERIOD.test(detail) && WARRANTY_DISTANCE.test(detail)
type SpecForPrice = { name: string; mileage: string; shaken: string; engine?: string; transmission?: string; drive?: string }

export function missingItems(p: PricingInput, monthlyFees = false, spec?: SpecForPrice): string[] {
  if (p.isAsk) return []
  const out: string[] = []
  if (spec) {
    if (!spec.name.trim()) out.push('車名（基本情報）')
    if (![spec.engine, spec.transmission, spec.drive].some((v) => (v ?? '').trim())) out.push('エンジン・ミッション・駆動のどれか（基本情報）')
    if (!spec.mileage.trim()) out.push('走行距離（基本情報）')
    if (METER_DOUBT.test(spec.mileage) && !meterNoteComplete(p.adItems.meterNote)) out.push('メーター交換前後の距離（例 交換前12万km・交換後3万km）')
    if (!spec.shaken.trim()) out.push('車検（基本情報）')
  }
  if (monthlyFees && p.registrationTiming === 'current' && !p.annualAutoTaxYen) out.push('自動車税の年額')
  if (!p.totalPriceYen) out.push('支払総額')
  if (!p.bodyPriceYen) out.push('車両本体')
  if (p.totalPriceYen && p.bodyPriceYen && p.bodyPriceYen > p.totalPriceYen) out.push('車両本体（支払総額より大きい）')
  if (!p.registrationRegion.trim()) out.push('登録地域')
  if (!p.deliveryTerms.trim()) out.push('納車条件')
  const a = p.adItems
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(a.firstRegistration)) out.push('初度登録年月')
  if (!a.inspection) out.push('定期点検整備')
  if (a.warranty.has && !warrantyComplete(a.warranty.detail)) out.push('保証の期間と距離（例 3か月または3,000km）')
  if (!a.recycle) out.push('リサイクル料金')
  if (!a.color.trim()) out.push('塗色')
  if (!/^[A-Za-z0-9]{3,}$/.test(a.chassisLast3.trim())) out.push('車台番号の下3桁')
  return out
}

export const yenText = (n: number | null) => (n ? `${n.toLocaleString('ja-JP')}円` : '—')

// 入力欄の文字 → 円（カンマ・円・万を許す）
export function yenFromInput(text: string): number | null {
  return parsePriceYen(text)
}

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
export function missingItems(p: PricingInput, monthlyFees = false): string[] {
  if (p.isAsk) return []
  const out: string[] = []
  if (monthlyFees && p.registrationTiming === 'current' && !p.annualAutoTaxYen) out.push('自動車税の年額')
  if (!p.totalPriceYen) out.push('支払総額')
  if (!p.bodyPriceYen) out.push('車両本体')
  if (p.totalPriceYen && p.bodyPriceYen && p.bodyPriceYen > p.totalPriceYen) out.push('車両本体（支払総額より大きい）')
  if (!p.registrationRegion.trim()) out.push('登録地域')
  if (!p.deliveryTerms.trim()) out.push('納車条件')
  const a = p.adItems
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(a.firstRegistration)) out.push('初度登録年月')
  if (!a.inspection) out.push('定期点検整備')
  if (a.warranty.has && !a.warranty.detail.trim()) out.push('保証の内容')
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

import { describe, expect, it } from 'vitest'
import { slugify } from './utils'
import { initialPricing, missingItems, parsePriceYen } from './pricing-form'
import type { CarBasicInfo } from '@/types'

describe('slugify（B7）', () => {
  it('両端のハイフンを除き、先頭は英数字', () => {
    expect(slugify('-Toyota Wish 1.8S-', 2009, 'abc')).toBe('toyota-wish-18s-abc')
    expect(slugify('BMW. XM', 2023, 'x1')).toBe('bmw-xm-x1')
  })
  it('英字以外の語が落ちたら年式を前に付ける', () => {
    expect(slugify('レンジローバー SE 4WD', 2015, 'q9')).toBe('2015-se-4wd-q9')
    expect(slugify('ハマー', 2006, 'q9')).toBe('2006-q9')
    expect(slugify('', undefined, 'q9')).toBe('car-q9')
  })
})

describe('価格欄', () => {
  it('旧「価格」の文字を円にする（読めなければ null）', () => {
    expect(parsePriceYen('4,680,000円')).toBe(4680000)
    expect(parsePriceYen('468万円')).toBe(4680000)
    expect(parsePriceYen('468.0万円')).toBe(4680000)
    expect(parsePriceYen('ASK')).toBeNull()
    expect(parsePriceYen('')).toBeNull()
  })

  const basic = { name: 'Toyota Wish', year: 2009, mileage: '6.5万km', price: '49.9万円', isAsk: false, shaken: '2027年3月', hasRepairHistory: false } as CarBasicInfo

  it('価格が無い車は、旧の価格を本体の候補に・当月登録を初期値にする', () => {
    const p = initialPricing(null, basic)
    expect(p).toMatchObject({ bodyPriceYen: 499000, totalPriceYen: null, registrationTiming: 'current', isAsk: false })
    expect(initialPricing(null, { ...basic, isAsk: true }).isAsk).toBe(true)
  })

  it('全部そろうまで足りない項目を出す。ASK は何も求めない', () => {
    const p = initialPricing(null, basic)
    expect(missingItems(p)).toContain('支払総額')
    expect(missingItems({ ...p, isAsk: true })).toEqual([])
    const full = {
      ...p, totalPriceYen: 599000, registrationRegion: '福岡県内', deliveryTerms: '店頭納車',
      adItems: { firstRegistration: '2009-04', inspection: 'with' as const, warranty: { has: false, period: '', distance: '' }, recycle: 'deposited' as const, color: '黒', chassisLast3: '123', meter: { exchanged: false, before: '', after: '' } },
    }
    expect(missingItems(full)).toEqual([])
    expect(missingItems({ ...full, bodyPriceYen: 700000 })).toContain('車両本体（支払総額より大きい）')
    // 保証ありは保証期間と保証走行距離の両方、メーター交換ありは交換前・交換後の両方（Worker と同じ）
    const warranty = (period: string, distance: string) => missingItems({ ...full, adItems: { ...full.adItems, warranty: { has: true, period, distance } } })
    expect(warranty('3か月', '')).toContain('保証走行距離')
    expect(warranty('3か月', '3,000km')).toEqual([])
    const spec = { name: 'Wish', mileage: '3万km（メーター交換）', shaken: '2027年3月', transmission: 'AT' }
    expect(missingItems(full, false, spec)).toContain('メーター交換（走行距離に「交換」「不明」などがあります）')
    const meter = (before: string) => missingItems({ ...full, adItems: { ...full.adItems, meter: { exchanged: true, before, after: '3万km' } } }, false, spec)
    expect(meter('')).toContain('メーター交換前・交換後の距離')
    expect(meter('12万km')).toEqual([])
    // 主な仕様区分（エンジン・ミッション・駆動のどれか）
    expect(missingItems(full, false, { name: 'Wish', mileage: '6.5万km', shaken: '2027年3月' })).toContain('エンジン・ミッション・駆動のどれか（基本情報）')
    expect(missingItems(full, false, { name: 'Wish', mileage: '6.5万km', shaken: '2027年3月', transmission: 'AT' })).toEqual([])
  })
})

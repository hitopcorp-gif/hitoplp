/// <reference types="node" />
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { autoCategories, detectMaker } from '../makers'
import { hasMoney, narrationHasMoney, stripMoneyForSns } from '../money'
import { CATEGORIES_KEY, writeCategories } from '../categories'
import { LISTING_KEY, parseListing, updateListing } from '../listing'
import { effectivePrice, PRICING_KEY, savePricing, unexpiredAutoTax } from '../pricing'
import { ConflictError, SLUG_MOVES_KEY } from '../r2-json'
import { rewriteLp } from '../lp-rewrite'
import { readFlags } from '../flags'
import { FakeR2Bucket } from './helpers'
import { fixture, moneyIn, pricing, row, spec, TUNDRA, WISH, XM } from './seed'
import { specFromHtml } from '../spec-from-html'

describe('メーカー表（B4）と自動の振り分け（B8）', () => {
  it('正式名に正す。表に無ければ出さない', () => {
    expect(detectMaker('RANGE ROVER SE 4WD')?.brand).toBe('Land Rover')
    expect(detectMaker('BMW. XM')?.brand).toBe('BMW')
    expect(detectMaker('Mercedes-AMG G63')?.brand).toBe('Mercedes-AMG')
    expect(detectMaker('', 'レンジローバー SE 4WD')?.brand).toBe('Land Rover')
    expect(detectMaker('Minibus 2000')).toBeNull()
    expect(detectMaker('Unknown Motors X')).toBeNull()
  })

  it('国で振り分け、北米専売の車種は例外。ヴィンテージは年式の基準で', () => {
    expect(autoCategories('Toyota Tundra CrewMax SR5', '', 2016, 1989)).toEqual(['american'])
    expect(autoCategories('Toyota Wish 1.8S', '', 2009, 1989)).toEqual([])
    expect(autoCategories('Chevrolet Corvette C2', '', 1963, 1989)).toEqual(['american', 'vintage'])
    expect(autoCategories('Porsche Cayenne', '', 2011, 1989)).toEqual(['european'])
    expect(autoCategories('謎の車', '', 1960, 1989)).toEqual([])
  })
})

describe('金額の表記', () => {
  it('¥・円・万円・漢数字の円を見つけ、走行距離などは見つけない', () => {
    for (const t of ['¥499,000', '￥1,390,000', '499.9万円', '42万円', '1,298,000円', '1億2000万円', '四百九十九万円']) expect(hasMoney(t)).toBe(true)
    for (const t of ['6.5万km', '2009年式', '車検2027年10月', '円熟の走り']) expect(hasMoney(t)).toBe(false)
  })

  it('読み上げ原稿のカタカナの金額も見つける', () => {
    expect(narrationHasMoney('ヨンヒャクキュウジュウキュウマンエンです')).toBe(true)
    expect(narrationHasMoney('車両本体はヨンヒャクロクジュウハチマンゴセン')).toBe(true)
    expect(narrationHasMoney('車両本体はヨンヒャクロクジュウハチ マン ゴセン')).toBe(true)
    expect(narrationHasMoney('価格は468・万')).toBe(true)
    expect(narrationHasMoney('総額はヨンヒャクロクジュウハチ･マンです')).toBe(true)
    expect(narrationHasMoney('ハイトップコーポレーション。マイ パッション イズ ワン コード。')).toBe(false)
  })

  it('SNS の投稿文は金額を外して案内を1回だけ入れる', () => {
    const out = stripMoneyForSns('価格¥499,000（支払総額59.9万円）')
    expect(moneyIn(out)).toEqual([])
    expect(out.match(/価格は在庫ページをご覧ください/g)?.length).toBe(1)
  })
})

describe('競合防止（V2b・V2h の Worker 側）', () => {
  it('分類を同時に2つ書くと、片方は競合で読み直して両方残る', async () => {
    const bucket = new FakeR2Bucket()
    const noWait = async () => {}
    bucket.beforePut = async () => {
      await writeCategories(bucket.asR2(), { slug: 'b', vehicleId: 'vb', categories: ['european'], manual: false }, noWait)
    }
    await writeCategories(bucket.asR2(), { slug: 'a', vehicleId: 'va', categories: ['american'], manual: false }, noWait)
    const doc = JSON.parse(await bucket.objects.get(CATEGORIES_KEY)!.text())
    expect(doc.bySlug).toEqual({ a: ['american'], b: ['european'] })
  })

  it('移行中の旧スラッグへの一覧・価格・分類の更新は 409 で何も書かない', async () => {
    const bucket = new FakeR2Bucket()
    await bucket.put(SLUG_MOVES_KEY, JSON.stringify({ old: { to: 'new', state: 'moving' } }))
    const before = bucket.snapshot()
    await expect(updateListing(bucket.asR2(), { slug: 'old', vehicleId: 'v', expectedVersion: 0, status: 'draft' }, 'now')).rejects.toBeInstanceOf(ConflictError)
    await expect(savePricing(bucket.asR2(), 'old', { ...pricing('v') }, 0, undefined, null, 'now')).rejects.toBeInstanceOf(ConflictError)
    await expect(writeCategories(bucket.asR2(), { slug: 'old', vehicleId: 'v', categories: [], manual: true })).rejects.toBeInstanceOf(ConflictError)
    expect(bucket.snapshot()).toEqual(before)
    expect(bucket.objects.has(LISTING_KEY) || bucket.objects.has(PRICING_KEY)).toBe(false)
  })

  it('読んだ後・書く前に移行が始まった価格の初回保存は、書く時に失敗→読み直し→409（旧にだけ入らない）', async () => {
    const bucket = new FakeR2Bucket()
    bucket.beforePut = async () => {
      await bucket.put(SLUG_MOVES_KEY, JSON.stringify({ old: { to: 'new', state: 'moving' } }))
      await bucket.put(PRICING_KEY, JSON.stringify({ version: 1, bySlug: {}, migrationEpoch: 1 })) // ⓪b の書き直し
    }
    await expect(savePricing(bucket.asR2(), 'old', { ...pricing('v') }, 0, undefined, null, 'now', )).rejects.toBeInstanceOf(ConflictError)
    expect(JSON.parse(await bucket.objects.get(PRICING_KEY)!.text()).bySlug).toEqual({})
  })
})

// V2: 本番の既存23件（読むだけで取得した HTML）を手元の配信関数に通す。
// 取得先のフォルダを PROD_LP_DIR で渡した時だけ動く（CI では飛ばす）
const dir = process.env.PROD_LP_DIR ?? ''
describe.skipIf(!dir || !existsSync(dir))('既存23件の配信結果（V2）', () => {
  it('全件: title・h1 が1つ・canonical・JOURNAL 0・金額は主表示だけ・音声は押した時だけ', () => {
    const files = readdirSync(dir).filter((f) => f.endsWith('.html'))
    const index = JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8')) as Array<{ slug: string; name: string; nameJa: string; year: number; status: 'published' | 'sold' }>
    expect(files.length).toBe(23)
    const table: string[] = []
    for (const e of index) {
      const raw = readFileSync(join(dir, `${e.slug}.html`), 'utf8')
      const r = row(e.slug, { name: e.name, nameJa: e.nameJa, year: e.year, status: e.status, audioKey: `audio/${e.slug}.mp3`, publishedSpec: spec({ name: e.name, year: e.year }) })
      for (const siteLinks of ['off', 'on']) {
        const html = rewriteLp(raw, { row: r, price: { kind: 'none', reason: 'no-pricing' }, flags: readFlags({ SITE_LINKS: siteLinks }), categoryUrl: null, year: 2026 })
        expect(html.match(/<h1[\s>]/g)?.length, e.slug).toBe(1)
        expect(html, e.slug).not.toMatch(/HI-TOP JOURNAL|HI-TOP Journal|認証工場|創業30年/)
        expect(moneyIn(html), e.slug).toEqual([])
        expect(html, e.slug).toContain(`<link rel="canonical" href="https://hi-top.net/stock/${e.slug}">`)
        expect(html.includes('https://hi-top.net/service/'), e.slug).toBe(siteLinks === 'on')
        expect(html.match(/new Audio\(/g)?.length ?? 0, e.slug).toBe(1)
        expect(html, e.slug).toContain('function au(){if(!a){a=new Audio(src)')
        expect(html, e.slug).not.toContain('alt=""')
        if (siteLinks === 'off') {
          const title = /<title>([^<]*)<\/title>/.exec(html)?.[1]
          const h1 = /<h1[^>]*>([\s\S]*?)<\/h1>/.exec(html)?.[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
          table.push(`| ${e.slug} | ${e.status} | ${title} | ${h1} | ${e.status === 'sold' ? html.includes('同じ種類の在庫を探す') : html.includes('この車について相談する')} |`)
        }
      }
    }
    console.info(['| slug | 状態 | title | h1 | 相談／売約の案内 |', '|---|---|---|---|---|', ...table].join('\n'))
  })
})

describe('移行: 本文の仕様欄から publishedSpec を読む（§6-2 ④b）', () => {
  it('既存ページの仕様欄と同じ値になり、欠けがあれば null', () => {
    expect(specFromHtml(fixture(WISH))).toEqual({
      name: 'Toyota Wish 1.8S', year: 2009, mileage: '6.5万km', shaken: '車検整備付', hasRepairHistory: false,
      transmission: 'AT', drive: 'FWD', engine: '1.8L 直列4気筒',
    })
    for (const slug of [TUNDRA, XM]) expect(specFromHtml(fixture(slug))?.year, slug).toBeGreaterThan(1900)
    expect(specFromHtml(fixture(WISH).replace(/<span class="sp-k sans">修復歴<\/span><span class="sp-v">なし<\/span>/, ''))).toBeNull()
  })
})

// 移行スクリプトの下見の出力（MIGRATE_OUT で渡した時だけ）を、新しい Worker がそのまま読めるか
const migOut = process.env.MIGRATE_OUT ?? ''
describe.skipIf(!migOut || !existsSync(migOut))('移行の下見の出力（§6-2 ④b）', () => {
  it('新しい一覧として読め、全ての行の本文が出力にあり、仕様欄が入っている', () => {
    const doc = parseListing(JSON.parse(readFileSync(join(migOut, 'lp/v2/index.json'), 'utf8')))
    expect(doc.rows.length).toBe(23)
    for (const r of doc.rows) {
      expect(existsSync(join(migOut, r.htmlKey)), r.slug).toBe(true)
      expect(r.publishedSpec, r.slug).toBeDefined()
      expect(r.listingVersion).toBe(1)
    }
  })
})

describe('月をまたいだ総額（MONTHLY_FEES）', () => {
  const r = row(WISH)
  const p = pricing(r.vehicleId, { updatedAt: '2026-11-10T00:00:00.000Z', annualAutoTaxYen: 36000 })
  const dec = Date.UTC(2026, 11, 6)
  it('既定（off）は翌月も同じ総額で「{今の月}中に登録」', () => {
    const e = effectivePrice(p, r, dec)
    expect(e.kind === 'valid' && [e.totalYen, e.condition.includes('2026年12月中に登録')]).toEqual([599000, true])
  })
  it('on の時は自動車税の未経過分を今の月で計算し直す。年額が無い車はお問い合わせ', () => {
    expect(unexpiredAutoTax(36000, 11)).toBe(12000)
    expect(unexpiredAutoTax(36000, 12)).toBe(9000)
    expect(unexpiredAutoTax(36000, 3)).toBe(0)
    const e = effectivePrice(p, r, dec, true)
    expect(e.kind === 'valid' && [e.totalYen, e.bodyYen, e.feesYen]).toEqual([596000, 499000, 97000])
    expect(effectivePrice({ ...p, annualAutoTaxYen: undefined }, r, dec, true).kind).toBe('none')
  })
  it('翌月に総額と関係ない欄だけ直して保存しても、公開の総額は変わらない。総額を直せば今の月が基準になる', async () => {
    const bucket = new FakeR2Bucket()
    const { version: _v, updatedAt: _u, ...input } = p
    await savePricing(bucket.asR2(), WISH, input, 0, undefined, null, '2026-11-10T00:00:00.000Z')
    const kept = await savePricing(bucket.asR2(), WISH, { ...input, deliveryTerms: '店頭納車' }, 1, undefined, null, '2026-12-06T00:00:00.000Z')
    const e = effectivePrice(kept, r, dec, true)
    expect(e.kind === 'valid' && e.totalYen).toBe(596000)
    const moved = await savePricing(bucket.asR2(), WISH, { ...input, totalPriceYen: 600000 }, 2, undefined, null, '2026-12-06T00:00:00.000Z')
    const e2 = effectivePrice(moved, r, dec, true)
    expect(e2.kind === 'valid' && e2.totalYen).toBe(600000)
  })
})

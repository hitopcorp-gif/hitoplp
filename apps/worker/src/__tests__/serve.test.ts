import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import app from '../index'
import { setClockForTest } from '../env'
import { resetImageCacheForTest } from '../images'
import { LISTING_KEY } from '../listing'
import { CATEGORIES_KEY } from '../categories'
import { SLUG_MOVES_KEY } from '../r2-json'
import { FakeR2Bucket } from './helpers'
import { makeEnv, moneyIn, pricing, row, seed, spec, TUNDRA, WISH, XM } from './seed'

// V2・V2e・V5・V6（構造化データの形）・V4（操作前に MP3 を読まない）の hitoplp 分
const NOW = Date.parse('2026-12-06T03:00:00Z')
const get = (path: string, env: ReturnType<typeof makeEnv>) => app.request(path, {}, env)
const ld = (html: string) => {
  const m = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html)
  return JSON.parse(m![1]) as Record<string, unknown> & { offers?: Record<string, unknown> }
}

describe('在庫の詳細の配信', () => {
  let bucket: FakeR2Bucket
  beforeEach(async () => {
    setClockForTest(() => NOW)
    resetImageCacheForTest()
    bucket = new FakeR2Bucket()
    const wish = row(WISH)
    await seed(bucket, [
      wish,
      row(TUNDRA, { status: 'sold', name: 'Toyota Tundra Double Cab', nameJa: 'トヨタ タンドラ', year: 2010, publishedSpec: spec({ name: 'Toyota Tundra Double Cab SR5', year: 2010 }) }),
      row(XM, { name: 'BMW XM', nameJa: 'BMW XM', year: 2025, publishedSpec: spec({ name: 'BMW XM', year: 2025 }) }),
      row('draft-car', { status: 'draft' }),
    ], {
      [WISH]: pricing(wish.vehicleId),
      [XM]: pricing(`veh-${XM.slice(0, 12)}`, { isAsk: true, pricedSpec: { year: 2025, hasRepairHistory: false } }),
    })
  })
  afterEach(() => setClockForTest(null))

  it('公開専用の道は 200・noindex・キャッシュしない。旧 /{slug} は SITE_LINKS=off なら同じ中身', async () => {
    const env = makeEnv(bucket)
    const pub = await get(`/public/${WISH}`, env)
    expect(pub.status).toBe(200)
    expect(pub.headers.get('x-robots-tag')).toBe('noindex')
    expect(pub.headers.get('cache-control')).toBe('no-cache, must-revalidate')
    const legacy = await get(`/${WISH}`, env)
    expect(legacy.status).toBe(200)
    expect(legacy.headers.get('x-robots-tag')).toBeNull()
    expect(await legacy.text()).toBe(await pub.text())
  })

  it('SITE_LINKS=on では、一覧に載った車の旧URLは hi-top.net の正規URLへ301', async () => {
    const res = await get(`/${WISH}`, makeEnv(bucket, { SITE_LINKS: 'on' }))
    expect(res.status).toBe(301)
    expect(res.headers.get('location')).toBe(`https://hi-top.net/stock/${WISH}`)
  })

  it('下書き・一覧に無い車は旧 /{slug}・/public/{slug} とも 404（保存済み HTML があっても）', async () => {
    for (const env of [makeEnv(bucket), makeEnv(bucket, { SITE_LINKS: 'on' })]) {
      for (const path of ['/draft-car', '/public/draft-car', '/no-such-car', '/public/no-such-car']) {
        expect((await get(path, env)).status).toBe(404)
      }
    }
  })

  it('一覧が無い・壊れている時は 503（下書き扱いにしない）', async () => {
    bucket.objects.delete(LISTING_KEY)
    expect((await get(`/public/${WISH}`, makeEnv(bucket))).status).toBe(503)
    await bucket.put(LISTING_KEY, '{broken')
    for (const path of [`/public/${WISH}`, `/${WISH}`, '/', '/american', '/api/image/lp/index.json']) {
      expect((await get(path, makeEnv(bucket))).status).toBe(503)
    }
  })

  it('有効な価格: 支払総額を主表示し、条件・内訳・必要表示事項を並べ、JSON-LD は Product+Car で同じ額', async () => {
    const html = await (await get(`/public/${WISH}`, makeEnv(bucket))).text()
    expect(html).toContain('<span class="price-num en">¥599,000</span>')
    expect(html).toContain('2026年12月中に登録・福岡県内登録・店頭納車の場合')
    expect(html).toContain('車両本体 ¥499,000・諸費用 ¥100,000')
    for (const k of ['車名・主な仕様区分', '初度登録年月', '走行距離', '定期点検整備付き', '保証なし', '修復歴', '預託済み', '塗色', '車台番号']) expect(html).toContain(k)
    const data = ld(html)
    expect(data['@type']).toEqual(['Product', 'Car'])
    expect(data.offers?.price).toBe(599000)
    expect(data.offers?.availability).toBe('https://schema.org/InStock')
    expect(data.brand).toEqual({ '@type': 'Brand', name: 'Toyota' })
    // 主表示と同じ額以外の金額（説明文の旧価格 ¥499,000 など）は出ない
    const others = moneyIn(html).filter((m) => !['¥599,000', '¥499,000', '¥100,000'].includes(m))
    expect(others).toEqual([])
    expect(html).not.toMatch(/content="[^"]*¥499,000/)
  })

  it('ASK・価格の無い車: 詳細も「価格はお問い合わせください」、金額は本文・meta・JSON-LD・共有文に0件', async () => {
    for (const slug of [XM, TUNDRA]) {
      const html = await (await get(`/public/${slug}`, makeEnv(bucket))).text()
      expect(html).toContain('価格はお問い合わせください')
      expect(moneyIn(html)).toEqual([])
      const data = ld(html)
      expect(data['@type']).toBe('Car')
      expect(data.offers).toBeUndefined()
    }
    // 説明文に旧価格「¥499,000」が入っているウィッシュも、価格が無ければ0件
    bucket.objects.delete('lp/pricing.json')
    const wish = await (await get(`/public/${WISH}`, makeEnv(bucket))).text()
    expect(moneyIn(wish)).toEqual([])
  })

  it('売約車: SoldOut・購入の電話/LINE ボタンを出さず「同じ種類の在庫を探す」と電話の案内', async () => {
    await seed(bucket, [row(TUNDRA, { status: 'sold', year: 2010, publishedSpec: spec({ year: 2010 }) })], {
      [TUNDRA]: pricing(`veh-${TUNDRA.slice(0, 12)}`, { pricedSpec: { year: 2010, hasRepairHistory: false } }),
    })
    const html = await (await get(`/public/${TUNDRA}`, makeEnv(bucket))).text()
    expect(ld(html).offers?.availability).toBe('https://schema.org/SoldOut')
    expect(html).toContain('同じ種類の在庫を探す')
    expect(html).not.toContain('この車について相談する')
    expect(html).not.toContain('lin.ee')
    expect(html).toContain('・売約済み')
  })

  it('販売中: ヒーロー直下と下の段に「この車について相談する」（SITE_LINKS=off は引数なしのフォーム）', async () => {
    const off = await (await get(`/public/${WISH}`, makeEnv(bucket))).text()
    expect(off.match(/この車について相談する/g)?.length).toBe(2)
    expect(off).toContain('href="https://hi-top.net/auto.html#contact"')
    expect(off).not.toContain('inquiry=stock')
    const on = await (await get(`/public/${WISH}`, makeEnv(bucket, { SITE_LINKS: 'on' }))).text()
    expect(on).toContain('auto.html?inquiry=stock&#38;car=')
    expect(on).toContain(encodeURIComponent(`https://hi-top.net/stock/${WISH}`))
  })

  it('SITE_LINKS の off／on で新しい入口へのリンクの有無が変わる', async () => {
    const off = await (await get(`/public/${WISH}`, makeEnv(bucket))).text()
    for (const u of ['/service/', '/stock/american/', '/stock/vintage/']) expect(off).not.toContain(`https://hi-top.net${u}`)
    const on = await (await get(`/public/${WISH}`, makeEnv(bucket, { SITE_LINKS: 'on' }))).text()
    for (const u of ['/service/', '/stock/american/', '/stock/vintage/']) expect(on).toContain(`https://hi-top.net${u}`)
  })

  it('title・見える日本語 h1・canonical・og・JOURNAL の廃止・alt・フッターの営業情報', async () => {
    const html = await (await get(`/public/${WISH}`, makeEnv(bucket))).text()
    expect(html).toContain('<title>トヨタ ウィッシュ 1.8S（2009年式）｜北九州の中古車｜HI-TOP</title>')
    expect(html.match(/<h1[\s>]/g)?.length).toBe(1)
    expect(html).toContain('<h1 class="hero-name-ja">トヨタ ウィッシュ 1.8S</h1>')
    expect(html).toContain(`<link rel="canonical" href="https://hi-top.net/stock/${WISH}">`)
    expect(html).toContain(`<meta property="og:url" content="https://hi-top.net/stock/${WISH}">`)
    for (const w of ['HI-TOP JOURNAL', 'HI-TOP Journal', '創業30年', '認証工場', '月曜', '火曜']) expect(html).not.toContain(w)
    expect(html).not.toContain('alt=""')
    expect(html).toContain('トヨタ ウィッシュ 1.8S 細部')
    expect(html).toContain('定休日なし（毎日営業）')
    expect(html).toContain('2009年式・北九州')
    expect(html).not.toContain('hitoplp-api.hitopcorp.workers.dev/toyota')
  })

  it('音声: 行に audioKey が無ければボタンもスクリプトも外す。あれば押した時に初めて読む', async () => {
    const none = await (await get(`/public/${WISH}`, makeEnv(bucket))).text()
    expect(none).not.toContain('new Audio(')
    expect(none).not.toContain('hero-audio-cta"')
    expect(none).not.toContain('id="audio-float"')
    await seed(bucket, [row(WISH, { audioKey: `audio/${WISH}/20261201000000-abcd.mp3` })])
    const html = await (await get(`/public/${WISH}`, makeEnv(bucket))).text()
    expect(html.match(/new Audio\(/g)?.length).toBe(1)
    expect(html).toContain('function au(){if(!a){a=new Audio(src)')
    expect(html).toContain(`api/image/audio/${WISH}/20261201000000-abcd.mp3`)
    expect(html).not.toContain(`audio/${WISH}.mp3`)
  })

  it('SERVE_MODE=minimal: 見た目の書き換えは止めるが、価格を伏せる・売約の表示は残す', async () => {
    bucket.objects.delete('lp/pricing.json')
    const env = makeEnv(bucket, { SERVE_MODE: 'minimal' })
    const html = await (await get(`/public/${WISH}`, env)).text()
    expect(html).not.toContain('hx-nav')
    expect(html).not.toContain('この車について相談する')
    expect(moneyIn(html)).toEqual([])
    expect(html).toContain('価格はお問い合わせください')
    const sold = await (await get(`/public/${TUNDRA}`, env)).text()
    expect(sold).toContain('この車は売約済みです')
    expect((await get('/american', env)).status).toBe(200)
    expect((await get('/vintage', env)).status).toBe(200)
  })

  it('付け替え済みの旧スラッグは workers.dev の旧URLから新URLへ301（一覧に無くても）', async () => {
    await bucket.put(SLUG_MOVES_KEY, JSON.stringify({ 'old-slug': { to: WISH, state: 'moved' } }))
    const res = await get('/old-slug', makeEnv(bucket))
    expect(res.status).toBe(301)
    expect(res.headers.get('location')).toBe(`https://hi-top.net/stock/${WISH}`)
  })
})

describe('一覧・カテゴリ・公開JSON・sitemap', () => {
  let bucket: FakeR2Bucket
  beforeEach(async () => {
    setClockForTest(() => NOW)
    resetImageCacheForTest()
    bucket = new FakeR2Bucket()
    await seed(bucket, [
      row(WISH),
      row('chevrolet-corvette-murxgifm', { name: 'Chevrolet Corvette C2', nameJa: 'シボレー コルベット', year: 1963 }),
      row('draft-car', { status: 'draft' }),
    ], { [WISH]: pricing(`veh-${WISH.slice(0, 12)}`) })
    await bucket.put('v-1792646333112-twyuusuh27e_640.webp', 'x')
  })
  afterEach(() => setClockForTest(null))

  it('一覧: 新しい title・h1、金額なし、640px 版（実在のものだけ）、先頭だけ eager', async () => {
    const res = await get('/', makeEnv(bucket))
    expect(res.headers.get('cache-control')).toBe('no-cache, must-revalidate')
    const html = await res.text()
    expect(html).toContain('<title>北九州の輸入車・アメ車の在庫｜HI-TOP</title>')
    expect(html).toContain('<h1>北九州の輸入車在庫</h1>')
    expect(moneyIn(html)).toEqual([])
    expect(html).toContain('v-1792646333112-twyuusuh27e_640.webp')
    expect(html.match(/fetchpriority="high"/g)?.length).toBe(1)
    expect(html).not.toContain('draft-car')
    expect(html).not.toContain('JOURNAL')
  })

  it('カテゴリ: 分類表がまだ無ければ 0台で 200、壊れていれば 503、あれば該当車だけ', async () => {
    const empty = await get('/american', makeEnv(bucket))
    expect(empty.status).toBe(200)
    expect(await empty.text()).toContain('ただいま掲載中のお車はありません')
    await bucket.put(CATEGORIES_KEY, '{broken')
    expect((await get('/vintage', makeEnv(bucket))).status).toBe(503)
    await bucket.put(CATEGORIES_KEY, JSON.stringify({ version: 1, bySlug: { 'chevrolet-corvette-murxgifm': ['american', 'vintage'] } }))
    const html = await (await get('/vintage', makeEnv(bucket))).text()
    expect(html).toContain('chevrolet-corvette-murxgifm')
    expect(html).not.toContain(WISH)
    expect(html).toContain('"@type":"BreadcrumbList"')
    expect(html).not.toContain('https://hi-top.net/service/')
  })

  it('公開JSON は金額を出さず、価格・分類・本文の生ファイルは外から読めない', async () => {
    const res = await get('/api/image/lp/index.json', makeEnv(bucket))
    const rows = await res.json() as Array<Record<string, unknown>>
    expect(rows.map((r) => r.slug).sort()).toEqual(['chevrolet-corvette-murxgifm', WISH].sort())
    expect(rows.every((r) => r.price === '詳細ページをご覧ください')).toBe(true)
    expect(moneyIn(JSON.stringify(rows))).toEqual([])
    for (const key of ['lp/pricing.json', 'lp/v2/index.json', 'lp/categories.json', `lp/${WISH}/1-abcd1234.html`]) {
      expect((await get(`/api/image/${key}`, makeEnv(bucket))).status).toBe(404)
    }
  })

  it('sitemap: 公開・売約の車だけ。lastmod は価格の保存日時・状態の変更日時・書き換えの公開日の新しい方', async () => {
    const xml = await (await get('/sitemap.xml', makeEnv(bucket))).text()
    expect(xml).not.toContain('draft-car')
    expect(xml).toContain(`<loc>https://hi-top.net/stock/${WISH}</loc><lastmod>2026-12-01</lastmod>`)
    expect(xml).not.toContain('/stock/american/')
    const on = await (await get('/sitemap.xml', makeEnv(bucket, { SITE_LINKS: 'on' }))).text()
    expect(on).toContain('<loc>https://hi-top.net/stock/american/</loc>')
  })
})

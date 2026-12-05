import { describe, expect, it } from 'vitest'
import app from '../index'
import { setClockForTest } from '../env'
import { LISTING_KEY } from '../listing'
import { PRICING_KEY } from '../pricing'
import { CATEGORIES_KEY } from '../categories'
import { ADMIN_KEY, fixture, listingOf, moneyIn, pricing, row, seed, spec, WISH } from './seed'
import { auth, env, NOW, putStatus, send, setupAdminTests, t, VID } from './admin-setup'

setupAdminTests()

// V2c・V2d・V2f・V2j・V2k・V2l・V2n の hitoplp 分（公開状態と価格）
describe('公開状態の上書き防止（V2j）と旧い名前への書き込み（V2k）', () => {
  it('公開 → 売約。古い画面（古い版）の公開・非公開は 409 で、一覧も本文も売約のまま', async () => {
    expect((await putStatus('published', 0)).status).toBe(200)
    const sold = await putStatus('sold', 1, fixture(WISH).replace('この車の話を、聞いてみる', '売約時の本文'))
    expect(sold.status).toBe(200)
    const before = t.bucket.snapshot()
    const stalePublish = await putStatus('published', 1)
    expect(stalePublish.status).toBe(409)
    expect((await stalePublish.json() as { error: string }).error).toContain('読み直してください')
    expect((await putStatus('draft', 1)).status).toBe(409)
    const rows = (await listingOf(t.bucket)).rows
    expect(rows[0].status).toBe('sold')
    expect(rows[0].listingVersion).toBe(2)
    // 古い画面が書いた本文（3-…）はどこからも指されず配信されない
    expect(rows[0].htmlKey).toBe(`lp/${WISH}/2-soldx1.html`)
    expect(t.bucket.objects.get(LISTING_KEY)!.etag).toBe(before[LISTING_KEY])
  })

  it('版を付けない更新（旧管理画面の形）は 409、旧い名前 lp/{slug}.html への本文の書き込みは 400', async () => {
    const legacy = await send('POST', '/api/lp-index', { slug: WISH, entry: { slug: WISH, name: 'x', nameJa: '', year: 2009, price: '¥1', heroUrl: '', status: 'published' } })
    expect(legacy.status).toBe(409)
    const up = await app.request(`/api/upload/lp/${WISH}.html`, { method: 'PUT', headers: { ...(await auth()), 'content-type': 'text/html' }, body: '<html>old</html>' }, env())
    expect(up.status).toBe(400)
    expect(t.bucket.objects.has(`lp/${WISH}.html`)).toBe(false)
  })

  it('非公開にした車の行は draft で残り、一覧・公開JSON・詳細には出ない', async () => {
    await putStatus('published', 0)
    expect((await putStatus('draft', 1)).status).toBe(200)
    expect((await listingOf(t.bucket)).rows[0].status).toBe('draft')
    expect((await app.request(`/public/${WISH}`, {}, env())).status).toBe(404)
    expect(await (await app.request('/api/image/lp/index.json', {}, env())).json()).toEqual([])
  })

  it('別の車（vehicleId）が使っているスラッグへの更新は 409 で何も変わらない（V2n）', async () => {
    await putStatus('published', 0)
    const before = t.bucket.snapshot()
    const res = await send('POST', '/api/lp-index', { slug: WISH, vehicleId: 'other-vehicle', expectedVersion: 1, status: 'draft' })
    expect(res.status).toBe(409)
    const p = await send('PUT', `/api/pricing/${WISH}`, { ...pricing('other-vehicle'), expectedVersion: 0 })
    expect(p.status).toBe(409)
    expect(t.bucket.snapshot()).toEqual(before)
  })
})

describe('価格（V2c・V2d・V2f・V2l・V2j）', () => {
  const body = (over: Record<string, unknown> = {}) => {
    const { version: _v, updatedAt: _u, pricedSpec: _p, ...rest } = pricing(VID)
    return { ...rest, expectedVersion: 0, currentSpec: { year: 2009, hasRepairHistory: false }, ...over }
  }
  const detail = async () => (await app.request(`/public/${WISH}`, {}, env())).text()

  it('公開中の車で価格を保存 → その1回で詳細に出る。状態・本文は変わらない。売約→下書き→再公開でも同じ額', async () => {
    await putStatus('published', 0)
    const htmlBefore = (await listingOf(t.bucket)).rows[0].htmlKey
    expect((await send('PUT', `/api/pricing/${WISH}`, body())).status).toBe(200)
    expect(await detail()).toContain('¥599,000')
    const r = (await listingOf(t.bucket)).rows[0]
    expect([r.status, r.htmlKey, r.listingVersion]).toEqual(['published', htmlBefore, 1])
    await putStatus('sold', 1)
    await putStatus('draft', 2)
    await putStatus('published', 3)
    expect(await detail()).toContain('¥599,000')
  })

  it('古い version の保存は 409。ASK にすると詳細・JSON-LD から金額が消え、外すと戻る', async () => {
    await putStatus('published', 0)
    await send('PUT', `/api/pricing/${WISH}`, body())
    expect((await send('PUT', `/api/pricing/${WISH}`, body({ totalPriceYen: 1 }))).status).toBe(409)
    expect((await send('PUT', `/api/pricing/${WISH}`, body({ isAsk: true, expectedVersion: 1 }))).status).toBe(200)
    expect(moneyIn(await detail())).toEqual([])
    await send('PUT', `/api/pricing/${WISH}`, body({ expectedVersion: 2 }))
    expect(await detail()).toContain('"price":599000')
  })

  it('総額・本体・必要表示事項のどれかが欠けた車はどこにも金額が出ない', async () => {
    await putStatus('published', 0)
    await send('PUT', `/api/pricing/${WISH}`, body({ bodyPriceYen: null }))
    expect(moneyIn(await detail())).toEqual([])
    await send('PUT', `/api/pricing/${WISH}`, body({ expectedVersion: 1, adItems: { ...pricing(VID).adItems, color: '' } }))
    expect(moneyIn(await detail())).toEqual([])
  })

  it('下書きの車で価格を保存しても状態は下書きのまま・公開されない', async () => {
    expect((await send('PUT', `/api/pricing/${WISH}`, body())).status).toBe(200)
    expect((await listingOf(t.bucket)).rows).toEqual([])
    expect((await app.request(`/public/${WISH}`, {}, env())).status).toBe(404)
  })

  it('一覧がまだ無い（移行前）時の公開は 503 で、1台だけの一覧を作らない', async () => {
    t.bucket.objects.delete(LISTING_KEY)
    expect((await putStatus('published', 0)).status).toBe(503)
    expect(t.bucket.objects.has(LISTING_KEY)).toBe(false)
  })

  it('新しい車: 下書きの間に価格を一度保存すれば、初回の公開から価格が出る（入れ直し不要）', async () => {
    expect((await send('PUT', `/api/pricing/${WISH}`, body())).status).toBe(200)
    await putStatus('published', 0)
    expect(await detail()).toContain('¥599,000')
  })

  it('年式か修復歴を変えて再公開すると価格が止まり1行出る。走行距離・車検の更新や車名の直しでは止まらない', async () => {
    await putStatus('published', 0)
    await send('PUT', `/api/pricing/${WISH}`, body())
    const renamed = await putStatus('published', 1, fixture(WISH), { publishedSpec: spec({ name: 'TOYOTA WISH 1.8S', mileage: '6.6万km', shaken: '2028年3月' }) })
    expect((await renamed.json() as { notice: string | null }).notice).toBeNull()
    const html = await detail()
    expect(html).toContain('¥599,000')
    expect(html).toContain('6.6万km')
    const changed = await putStatus('published', 2, fixture(WISH), { publishedSpec: spec({ hasRepairHistory: true }) })
    expect((await changed.json() as { notice: string }).notice).toContain('年式か修復歴が変わった')
    expect(moneyIn(await detail())).toEqual([])
    // 価格欄を保存し直すと「あり」で出る
    await send('PUT', `/api/pricing/${WISH}`, body({ expectedVersion: 1 }))
    const again = await detail()
    expect(again).toContain('¥599,000')
    expect(again).toMatch(/<dt>修復歴<\/dt><dd>あり<\/dd>/)
  })

  it('当月登録は月が替わっても同じ総額で続く。決め打ちの月が過ぎたらお問い合わせ', async () => {
    await putStatus('published', 0)
    await send('PUT', `/api/pricing/${WISH}`, body())
    setClockForTest(() => Date.parse('2027-01-05T00:00:00Z'))
    const next = await detail()
    expect(next).toContain('¥599,000')
    expect(next).toContain('2027年1月中に登録')
    setClockForTest(() => NOW)
    await send('PUT', `/api/pricing/${WISH}`, body({ registrationTiming: '2026-12', expectedVersion: 1 }))
    expect(await detail()).toContain('¥599,000')
    setClockForTest(() => Date.parse('2027-01-05T00:00:00Z'))
    expect(moneyIn(await detail())).toEqual([])
  })

  it('旧管理画面と同じ形の一覧更新（price に旧価格）を送っても表示は変わらない。価格だけの保存で sitemap の lastmod が進む', async () => {
    await putStatus('published', 0)
    await send('POST', '/api/lp-index', { slug: WISH, entry: { slug: WISH, name: 'x', nameJa: '', year: 2009, price: '¥9,999,999', heroUrl: '', status: 'published' } })
    expect(await detail()).not.toContain('9,999,999')
    setClockForTest(() => Date.parse('2026-12-20T00:00:00Z'))
    await send('PUT', `/api/pricing/${WISH}`, body())
    expect(await (await app.request('/sitemap.xml', {}, env())).text()).toContain(`${WISH}</loc><lastmod>2026-12-20</lastmod>`)
  })

  it('ログインなし・未許可のアカウントでは価格を読めない', async () => {
    expect((await app.request(`/api/pricing/${WISH}`, {}, env())).status).toBe(401)
    expect((await send('GET', `/api/pricing/${WISH}`, undefined, await auth('stranger'))).status).toBe(403)
  })
})


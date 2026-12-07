import { describe, expect, it } from 'vitest'
import { PRICING_KEY } from '../pricing'
import { LISTING_KEY } from '../listing'
import { ADMIN_KEY, fixture, listingOf, pricing, WISH } from './seed'
import { auth, putStatus, send, setupAdminTests, t, VID } from './admin-setup'

setupAdminTests()

// 公開・売約は、画面が読んだ車両データの編集番号（editRev）と価格の版が、今と同じ時だけ通す
const html = fixture(WISH)
const errorOf = async (res: Response) => (await res.json() as { error: string }).error
const putPrice = (version: number) => t.bucket.put(PRICING_KEY, JSON.stringify({ version: 1, bySlug: { [WISH]: pricing(VID, { version }) } }))
const listingEtag = () => t.bucket.objects.get(LISTING_KEY)!.etag

describe('公開の版の確かめ', () => {
  it('車両データも価格も読んだ時のままなら、公開・公開し直し・売約ができる', async () => {
    t.editRev = 4
    await putPrice(2)
    expect((await putStatus('published', 0)).status).toBe(200)
    expect((await putStatus('published', 1)).status).toBe(200) // 公開中のまま書き出し直す
    expect((await putStatus('sold', 2)).status).toBe(200)
    expect((await listingOf(t.bucket)).rows[0]).toMatchObject({ status: 'sold', listingVersion: 3 })
    // 車両データは、押した人のログインで、編集番号だけを読む
    expect(t.firestoreCalls[0].url).toContain(`/documents/vehiclesV2/${VID}?mask.fieldPaths=editRev`)
    expect(t.firestoreCalls[0].authorization).toMatch(/^Bearer /)
  })

  it('編集番号がまだ無い車は 0 として扱う', async () => {
    t.editRev = null
    expect((await putStatus('published', 0)).status).toBe(200)
  })

  it.each(['published', 'sold'] as const)('%s: ほかの人が車両データを直していたら 409 で、一覧は変わらない', async (status) => {
    await putStatus('published', 0)
    const before = listingEtag()
    t.editRev = 1
    const res = await putStatus(status, 1, html, { expectedEditRev: 0 })
    expect(res.status).toBe(409)
    expect(await errorOf(res)).toBe('ほかで直されました。読み直してください。')
    expect(listingEtag()).toBe(before)
  })

  it('ほかの人が価格を直していたら 409 で、一覧も価格も変わらない', async () => {
    await putPrice(1)
    await putStatus('published', 0)
    await putPrice(2)
    const before = [listingEtag(), t.bucket.objects.get(PRICING_KEY)!.etag]
    const res = await putStatus('published', 1, html, { expectedPricingVersion: 1 })
    expect(res.status).toBe(409)
    expect(await errorOf(res)).toBe('ほかで直されました。読み直してください。')
    expect([listingEtag(), t.bucket.objects.get(PRICING_KEY)!.etag]).toEqual(before)
  })

  it('一覧の書き込みをやり直す間に車両データが直されたら、やり直しの時に 409', async () => {
    t.bucket.beforePut = null
    await putStatus('published', 0)
    const key = `lp/${WISH}/2-retry1.html`
    await t.bucket.put(key, html)
    t.bucket.beforePut = async () => {
      t.editRev = 1
      await t.bucket.put(LISTING_KEY, await t.bucket.objects.get(LISTING_KEY)!.text()) // ほかの車の更新で etag が変わった
    }
    const row = (await listingOf(t.bucket)).rows[0]
    const res = await send('POST', '/api/lp-index', {
      slug: WISH, vehicleId: VID, expectedVersion: 1, status: 'published', htmlKey: key, publishedSpec: row.publishedSpec,
      entry: { name: row.name, nameJa: row.nameJa, year: row.year, heroUrl: '' }, expectedEditRev: 0, expectedPricingVersion: 0,
    })
    expect(res.status).toBe(409)
    expect((await listingOf(t.bucket)).rows[0].listingVersion).toBe(1)
  })

  it.each([
    ['編集番号が無い', { expectedEditRev: undefined }],
    ['価格の版が無い', { expectedPricingVersion: undefined }],
    ['編集番号が数でない', { expectedEditRev: '0' }],
    ['価格の版が負', { expectedPricingVersion: -1 }],
  ])('版を持たない古い呼び方（%s）の公開は 409 で何も変えない', async (_name, over) => {
    const before = listingEtag()
    const res = await putStatus('published', 0, html, over)
    expect(res.status).toBe(409)
    expect(await errorOf(res)).toContain('読み直してください')
    expect(listingEtag()).toBe(before)
  })

  it('非公開・片付けは中身を書き出さないので、今までどおり一覧の版だけで通る', async () => {
    await putStatus('published', 0)
    t.editRev = 9
    t.firestoreCalls = []
    expect((await putStatus('draft', 1)).status).toBe(200)
    expect((await putStatus('archived', 2)).status).toBe(200)
    expect(t.firestoreCalls).toEqual([])
  })

  it('道具の鍵では車両データの版を確かめられないので、公開は 403（非公開は今までどおり）', async () => {
    await putStatus('published', 0)
    const key = { 'X-Admin-API-Key': ADMIN_KEY, 'content-type': 'application/json' }
    const r = (await listingOf(t.bucket)).rows[0]
    const body = {
      slug: WISH, vehicleId: VID, expectedVersion: 1, entry: { name: r.name, nameJa: r.nameJa, year: r.year, heroUrl: '' },
      publishedSpec: r.publishedSpec, htmlKey: r.htmlKey, expectedEditRev: 0, expectedPricingVersion: 0,
    }
    expect((await send('POST', '/api/lp-index', { ...body, status: 'published' }, key)).status).toBe(403)
    expect((await send('POST', '/api/lp-index', { slug: WISH, vehicleId: VID, expectedVersion: 1, status: 'draft' }, key)).status).toBe(200)
  })

  it('車両データを読めない時は 503、無い時は 409。どちらも公開しない', async () => {
    const before = listingEtag()
    t.firestoreStatus = 500
    expect((await putStatus('published', 0)).status).toBe(503)
    t.firestoreStatus = 404
    expect((await putStatus('published', 0)).status).toBe(409)
    expect(listingEtag()).toBe(before)
  })

  it('読み込みの窓口が価格の版を返す。価格ファイルが壊れている間は null で、null どうしなら公開は止めない', async () => {
    const state = async () => (await send('GET', `/api/lp-index/${WISH}`)).json() as Promise<{ pricingVersion: number | null }>
    expect((await state()).pricingVersion).toBe(0)
    await putPrice(3)
    expect((await state()).pricingVersion).toBe(3)
    await putStatus('published', 0)
    expect((await state()).pricingVersion).toBe(3)
    await t.bucket.put(PRICING_KEY, '{壊れた')
    expect((await state()).pricingVersion).toBeNull()
    expect((await putStatus('published', 1, html, { expectedPricingVersion: 3 })).status).toBe(409)
    expect((await putStatus('published', 1, html, { expectedPricingVersion: null })).status).toBe(200)
  })
})

describe('公開中のまま書き出し直す（?republish=1）と、本文の上書き', () => {
  it('公開中なら通る。下書き・売約の車は 409 で、新しく公開しない', async () => {
    expect((await putStatus('published', 0, html, { republish: true })).status).toBe(409)
    expect((await putStatus('published', 0)).status).toBe(200)
    expect((await putStatus('published', 1, html, { republish: true })).status).toBe(200)
    expect((await putStatus('sold', 2)).status).toBe(200)
    expect((await putStatus('published', 3, html, { republish: true })).status).toBe(409)
    expect((await listingOf(t.bucket)).rows[0]).toMatchObject({ status: 'sold', listingVersion: 3 })
  })

  it('配信中の本文と同じ名前へは上げ直せない（版の確かめを通さずに中身を替えさせない）', async () => {
    await putStatus('published', 0)
    const key = (await listingOf(t.bucket)).rows[0].htmlKey
    const before = t.bucket.objects.get(key)!.etag
    const res = await send('PUT', `/api/upload/${key}`, '<html>差し替え</html>', { ...(await auth()), 'content-type': 'text/html' })
    expect(res.status).toBe(409)
    expect(t.bucket.objects.get(key)!.etag).toBe(before)
  })
})

describe('価格ファイルの読み取りの失敗', () => {
  it('壊れている時だけ null。R2 に届かない一時的な失敗では公開しない', async () => {
    const before = listingEtag()
    const get = t.bucket.get.bind(t.bucket)
    t.bucket.get = async (key: string) => {
      if (key === PRICING_KEY) throw new Error('R2 network error')
      return get(key)
    }
    expect((await putStatus('published', 0, html, { expectedPricingVersion: null })).status).not.toBe(200)
    expect(listingEtag()).toBe(before)
  })
})

describe('価格が一時的に読めない時の読み込み', () => {
  it('一覧の版は返すので非公開はでき、価格の版が無いので公開は 409', async () => {
    await putStatus('published', 0)
    const get = t.bucket.get.bind(t.bucket)
    t.bucket.get = async (key: string) => {
      if (key === PRICING_KEY) throw new Error('R2 network error')
      return get(key)
    }
    const state = await (await send('GET', `/api/lp-index/${WISH}`)).json() as Record<string, unknown>
    expect(state).toMatchObject({ listingVersion: 1, status: 'published' })
    expect('pricingVersion' in state).toBe(false)
    expect((await putStatus('published', 1, html, { expectedPricingVersion: undefined })).status).toBe(409)
    expect((await putStatus('draft', 1)).status).toBe(200)
  })
})

describe('一覧の本文を読めない時の価格の保存', () => {
  it('一覧が無いのではなく読めない時は、価格を保存しない', async () => {
    await putStatus('published', 0)
    const get = t.bucket.get.bind(t.bucket)
    t.bucket.get = async (key: string) => {
      const o = await get(key)
      if (key === LISTING_KEY && o) return Object.assign(Object.create(o), { text: async () => { throw new Error('read failed') } })
      return o
    }
    const { version: _v, updatedAt: _u, pricedSpec: _p, ...p } = pricing(VID)
    const res = await send('PUT', `/api/pricing/${WISH}`, { ...p, expectedVersion: 0, currentSpec: { year: 2009, hasRepairHistory: false } })
    expect(res.status).not.toBe(200)
    expect(t.bucket.objects.has(PRICING_KEY)).toBe(false)
  })
})

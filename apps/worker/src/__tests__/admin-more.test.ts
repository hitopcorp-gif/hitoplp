import { describe, expect, it } from 'vitest'
import app from '../index'
import { LISTING_KEY } from '../listing'
import { PRICING_KEY } from '../pricing'
import { CATEGORIES_KEY } from '../categories'
import { ADMIN_KEY, fixture, listingOf, moneyIn, pricing, row, seed, spec, WISH } from './seed'
import { auth, env, NOW, putStatus, send, setupAdminTests, t, VID } from './admin-setup'

setupAdminTests()

// V2m・V2o・V2l・V2b・V5 の hitoplp 分（停止・音声・片付け・分類・自動生成・SNS）
describe('停止スイッチ（V2m）', () => {
  it('ADMIN_WRITES=off で書き込みの道は全部 503 で R2 が変わらず、配信・読み取りは 200', async () => {
    await seed(t.bucket, [row(WISH)])
    const off = env({ ADMIN_WRITES: 'off' })
    const before = t.bucket.snapshot()
    const h = await auth()
    const writes: Array<[string, string, unknown]> = [
      ['PUT', `/api/upload/lp/${WISH}/2-abcd1234.html`, '<html></html>'],
      ['POST', '/api/lp-index', { slug: WISH, vehicleId: VID, expectedVersion: 1, status: 'draft' }],
      ['PUT', `/api/pricing/${WISH}`, { ...pricing(VID), expectedVersion: 0 }],
      ['PUT', `/api/categories/${WISH}`, { vehicleId: VID, categories: ['vintage'] }],
      ['POST', '/api/tts', { text: 'こんにちは', slug: WISH }],
      ['DELETE', `/api/admin/vehicle/${WISH}`, undefined],
    ]
    for (const [m, p, b] of writes) expect((await send(m, p, b, h, off)).status).toBe(503)
    const create = await app.request('/api/admin/lp/create', { method: 'POST', headers: { 'X-Admin-API-Key': ADMIN_KEY }, body: '{}' }, off)
    expect(create.status).toBe(503)
    expect(t.bucket.snapshot()).toEqual(before)
    expect((await app.request(`/public/${WISH}`, {}, off)).status).toBe(200)
    expect((await app.request('/', {}, off)).status).toBe(200)
    expect((await send('GET', `/api/lp-index/${WISH}`, undefined, h, off)).status).toBe(200)
  })
})

describe('音声（V2o）', () => {
  it('金額の無い原稿で再生成 → その1操作で公開ページの音声が新しくなり、古い音声は公開側で 404', async () => {
    await seed(t.bucket, [row(WISH, { audioKey: `audio/${WISH}.mp3` })])
    await t.bucket.put(`audio/${WISH}.mp3`, 'old')
    expect((await app.request(`/api/image/audio/${WISH}.mp3`, {}, env())).status).toBe(200)
    const res = await send('POST', '/api/tts', { text: '[calm] ハイトップコーポレーション。', slug: WISH, vehicleId: VID })
    const data = await res.json() as { audioKey: string; publicApplied: boolean; notice: string | null }
    expect(data.publicApplied).toBe(true)
    expect(data.audioKey).toMatch(new RegExp(`^audio/${WISH}/\\d{14}-[a-z0-9]+\\.mp3$`))
    expect((await listingOf(t.bucket)).rows[0].audioKey).toBe(data.audioKey)
    expect((await app.request(`/api/image/${data.audioKey}`, {}, env())).status).toBe(200)
    expect((await app.request(`/api/image/audio/${WISH}.mp3`, {}, env())).status).toBe(404)
    expect(await (await app.request(`/public/${WISH}`, {}, env())).text()).toContain(data.audioKey)
  })

  it('金額を含む原稿なら公開ページの音声は変わらず、管理画面に1行。管理側の試聴の道では聞ける', async () => {
    await seed(t.bucket, [row(WISH, { audioKey: `audio/${WISH}/20261101000000-good.mp3` })])
    const res = await send('POST', '/api/tts', { text: '価格は四百九十九万円です。', slug: WISH, vehicleId: VID })
    const data = await res.json() as { audioKey: string; publicApplied: boolean; notice: string }
    expect(data.publicApplied).toBe(false)
    expect(data.notice).toBe('金額を読んでいるので公開ページの音声は変えていません')
    expect((await listingOf(t.bucket)).rows[0].audioKey).toBe(`audio/${WISH}/20261101000000-good.mp3`)
    expect((await app.request(`/api/image/${data.audioKey}`, {}, env())).status).toBe(404)
    expect((await send('GET', `/api/admin/audio/${data.audioKey}`, undefined, await auth())).status).toBe(200)
    expect((await app.request(`/api/admin/audio/${data.audioKey}`, {}, env())).status).toBe(401)
  })
})

describe('削除＝片付け（V2l）', () => {
  it('社員の削除で公開ページ・一覧から消え（404）、本文は残る。完全な削除は社長以外 403', async () => {
    await putStatus('published', 0)
    await send('PUT', `/api/pricing/${WISH}`, { ...pricing(VID), expectedVersion: 0 })
    const staff = await auth('staff-uid-2')
    expect((await send('POST', '/api/lp-index', { slug: WISH, vehicleId: VID, expectedVersion: 1, status: 'archived' }, staff)).status).toBe(200)
    expect((await app.request(`/public/${WISH}`, {}, env())).status).toBe(404)
    expect(t.bucket.objects.has(`lp/${WISH}/1-publx0.html`)).toBe(true)
    // ②（車両データの印）で失敗した時のやり直し: 同じ片付けをもう一度送っても状態は片付けのまま
    expect((await send('POST', '/api/lp-index', { slug: WISH, vehicleId: VID, expectedVersion: 2, status: 'archived' }, staff)).status).toBe(200)
    expect((await send('DELETE', `/api/admin/vehicle/${WISH}`, undefined, staff)).status).toBe(403)
    expect((await send('GET', '/api/admin/owner', undefined, staff)).status).toBe(403)
    expect((await send('GET', '/api/admin/owner', undefined, await auth())).status).toBe(200)
    expect((await app.request(`/api/admin/vehicle/${WISH}`, { method: 'DELETE', headers: { 'X-Admin-API-Key': ADMIN_KEY } }, env())).status).toBe(401)
    // 渡した車両IDが一覧の行と違えば、URLの下の本文・一覧の行・その車の価格には触らない（同じURLの別の車を守る）
    const other = await send('DELETE', `/api/admin/vehicle/${WISH}?vehicleId=other-car`, undefined, await auth())
    expect(await other.json()).toMatchObject({ ok: true, filesKept: true })
    expect(JSON.parse(await t.bucket.objects.get(PRICING_KEY)!.text()).bySlug[WISH]?.vehicleId).toBe(VID)
    expect(t.bucket.objects.has(`lp/${WISH}/1-publx0.html`)).toBe(true)
    expect((await listingOf(t.bucket)).rows).toHaveLength(1)
    const owner = await send('DELETE', `/api/admin/vehicle/${WISH}?vehicleId=${VID}`, undefined, await auth())
    expect(owner.status).toBe(200)
    expect(t.bucket.objects.has(`lp/${WISH}/1-publx0.html`)).toBe(false)
    expect((await listingOf(t.bucket)).rows).toEqual([])
    expect(JSON.parse(await t.bucket.objects.get(PRICING_KEY)!.text()).bySlug[WISH]).toBeUndefined()
    // 一度も公開していない車（行が無い）の完全な削除も通る（公開先に何も無い）
    // 車両IDが無ければ断り、あれば、その車の分だけを消す（同じURLの別の車の価格は残る）
    expect((await send('DELETE', '/api/admin/vehicle/never-listed-car-x1', undefined, await auth())).status).toBe(400)
    await send('PUT', '/api/pricing/never-listed-car-x1', { ...pricing('other-car'), expectedVersion: 0, currentSpec: { year: 2009, hasRepairHistory: false } })
    expect((await send('DELETE', '/api/admin/vehicle/never-listed-car-x1?vehicleId=my-car', undefined, await auth())).status).toBe(200)
    expect(JSON.parse(await t.bucket.objects.get(PRICING_KEY)!.text()).bySlug['never-listed-car-x1']?.vehicleId).toBe('other-car')
  })
})

describe('分類の維持（V2b）と自動の振り分け', () => {
  it('公開で自動の分類が付き、売約・再公開でも消えない。手で直した値は自動より優先', async () => {
    await send('POST', '/api/lp-index', {}) // 形の悪い要求は 400 で何も書かない
    await putStatus('published', 0, fixture(WISH), { entry: { name: 'Chevrolet Corvette', nameJa: 'シボレー コルベット', year: 1963, heroUrl: '' }, publishedSpec: spec({ year: 1963 }) })
    const read = async () => JSON.parse(await t.bucket.objects.get(CATEGORIES_KEY)!.text()).bySlug[WISH]
    expect(await read()).toEqual(['american', 'vintage'])
    await putStatus('sold', 1, fixture(WISH), { entry: { name: 'Chevrolet Corvette', nameJa: '', year: 1963, heroUrl: '' }, publishedSpec: spec({ year: 1963 }) })
    expect(await read()).toEqual(['american', 'vintage'])
    expect((await send('PUT', `/api/categories/${WISH}`, { vehicleId: VID, categories: ['american'] })).status).toBe(200)
    await putStatus('published', 2, fixture(WISH), { entry: { name: 'Chevrolet Corvette', nameJa: '', year: 1963, heroUrl: '' }, publishedSpec: spec({ year: 1963 }) })
    expect(await read()).toEqual(['american'])
  })
})

describe('自動生成（/lp-publish の Worker 側）', () => {
  it('別の車が使っているスラッグは 409。旧い名前 lp/{slug}.html には書かない', async () => {
    await seed(t.bucket, [row(WISH)])
    const res = await app.request('/api/admin/lp/create', {
      method: 'POST',
      headers: { 'X-Admin-API-Key': ADMIN_KEY, 'content-type': 'application/json' },
      body: JSON.stringify({ vehicleId: 'someone-else', slug: WISH, basicInfo: { name: 'X' }, photos: [{ url: 'https://x/a.webp', tag: 'hero', order: 0, id: '1' }], skipTts: true }),
    }, env())
    expect(res.status).toBe(409)
    expect([...t.bucket.objects.keys()].some((k) => /^lp\/[^/]+\.html$/.test(k))).toBe(false)
  })
})

describe('SNS 素材（V5）', () => {
  it('保存済みの投稿文の金額は外して「価格は在庫ページをご覧ください」に置き換える', async () => {
    const res = await send('POST', '/api/sns/strip-price', { text: '2009年式ウィッシュ。¥499,000。走行6.5万km。' })
    const { text } = await res.json() as { text: string }
    expect(moneyIn(text)).toEqual([])
    expect(text).toContain('価格は在庫ページをご覧ください')
    expect(text).toContain('6.5万km')
  })
})

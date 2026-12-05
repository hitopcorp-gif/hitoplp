import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import app from '../index'
import { resetJwksCacheForTest } from '../auth'
import { setClockForTest } from '../env'
import { LISTING_KEY } from '../listing'
import { PRICING_KEY } from '../pricing'
import { CATEGORIES_KEY } from '../categories'
import { FakeR2Bucket, jwksFetcher, makeSigner, validClaims, type TestSigner } from './helpers'
import { ADMIN_KEY, fixture, listingOf, makeEnv, moneyIn, pricing, row, seed, spec, WISH } from './seed'

// V2c・V2d・V2f・V2j・V2k・V2l・V2m・V2n・V2o・V2b の hitoplp 分（管理画面の窓口）
const NOW = Date.parse('2026-12-06T03:00:00Z')
const VID = `veh-${WISH.slice(0, 12)}`

let bucket: FakeR2Bucket
let signer: TestSigner
let ttsCalls = 0

beforeEach(async () => {
  resetJwksCacheForTest()
  setClockForTest(() => NOW)
  bucket = new FakeR2Bucket()
  bucket.clock = () => NOW
  signer = await makeSigner()
  ttsCalls = 0
  const jwks = jwksFetcher(signer.jwks)
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input)
    if (url.includes('securetoken@system.gserviceaccount.com')) return jwks(url)
    if (url.startsWith('https://api.elevenlabs.io/')) {
      ttsCalls++
      return new Response(new Uint8Array([0x49, 0x44, 0x33, 1, 2, 3]), { headers: { 'content-type': 'audio/mpeg' } })
    }
    throw new Error(`試験中は外へ通信しない: ${url}`)
  }))
})
afterEach(() => {
  vi.unstubAllGlobals()
  setClockForTest(null)
})

const nowSec = () => Math.floor(Date.now() / 1000) // トークンの期限は本物の時計で確かめられる
async function auth(uid?: string): Promise<Record<string, string>> {
  const token = await signer.sign(validClaims(nowSec(), uid ? { sub: uid, user_id: uid } : {}))
  return { Authorization: `Bearer ${token}`, 'content-type': 'application/json' }
}
const env = (o: Record<string, string> = {}) => makeEnv(bucket, { ELEVENLABS_API_KEY: 'k', ELEVENLABS_VOICE_ID: 'v', ...o })
const send = async (method: string, path: string, body?: unknown, headers?: Record<string, string>, e = env()) =>
  app.request(path, { method, headers: headers ?? (await auth()), ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }) }, e)

// 管理画面の公開・売約と同じ手順: 新しい名前に本文を書く → 読んだ版を付けて一覧を更新
async function putStatus(status: 'published' | 'sold' | 'draft' | 'archived', expectedVersion: number, html = fixture(WISH), over: Record<string, unknown> = {}) {
  const listed = status === 'published' || status === 'sold'
  const htmlKey = `lp/${WISH}/${expectedVersion + 1}-${status.slice(0, 4)}x${expectedVersion}.html`
  if (listed) {
    const up = await app.request(`/api/upload/${htmlKey}`, { method: 'PUT', headers: { ...(await auth()), 'content-type': 'text/html' }, body: html }, env())
    expect(up.status).toBe(200)
  }
  return send('POST', '/api/lp-index', {
    slug: WISH, vehicleId: VID, expectedVersion, status,
    ...(listed ? { htmlKey, entry: { name: 'Toyota Wish 1.8S', nameJa: 'トヨタ ウィッシュ 1.8S', year: 2009, heroUrl: '' }, publishedSpec: spec() } : {}),
    ...over,
  })
}

describe('公開状態の上書き防止（V2j）と旧い名前への書き込み（V2k）', () => {
  it('公開 → 売約。古い画面（古い版）の公開・非公開は 409 で、一覧も本文も売約のまま', async () => {
    expect((await putStatus('published', 0)).status).toBe(200)
    const sold = await putStatus('sold', 1, fixture(WISH).replace('この車の話を、聞いてみる', '売約時の本文'))
    expect(sold.status).toBe(200)
    const before = bucket.snapshot()
    const stalePublish = await putStatus('published', 1)
    expect(stalePublish.status).toBe(409)
    expect((await stalePublish.json() as { error: string }).error).toContain('読み直してください')
    expect((await putStatus('draft', 1)).status).toBe(409)
    const rows = (await listingOf(bucket)).rows
    expect(rows[0].status).toBe('sold')
    expect(rows[0].listingVersion).toBe(2)
    // 古い画面が書いた本文（3-…）はどこからも指されず配信されない
    expect(rows[0].htmlKey).toBe(`lp/${WISH}/2-soldx1.html`)
    expect(bucket.objects.get(LISTING_KEY)!.etag).toBe(before[LISTING_KEY])
  })

  it('版を付けない更新（旧管理画面の形）は 409、旧い名前 lp/{slug}.html への本文の書き込みは 400', async () => {
    const legacy = await send('POST', '/api/lp-index', { slug: WISH, entry: { slug: WISH, name: 'x', nameJa: '', year: 2009, price: '¥1', heroUrl: '', status: 'published' } })
    expect(legacy.status).toBe(409)
    const up = await app.request(`/api/upload/lp/${WISH}.html`, { method: 'PUT', headers: { ...(await auth()), 'content-type': 'text/html' }, body: '<html>old</html>' }, env())
    expect(up.status).toBe(400)
    expect(bucket.objects.has(`lp/${WISH}.html`)).toBe(false)
  })

  it('非公開にした車の行は draft で残り、一覧・公開JSON・詳細には出ない', async () => {
    await putStatus('published', 0)
    expect((await putStatus('draft', 1)).status).toBe(200)
    expect((await listingOf(bucket)).rows[0].status).toBe('draft')
    expect((await app.request(`/public/${WISH}`, {}, env())).status).toBe(404)
    expect(await (await app.request('/api/image/lp/index.json', {}, env())).json()).toEqual([])
  })

  it('別の車（vehicleId）が使っているスラッグへの更新は 409 で何も変わらない（V2n）', async () => {
    await putStatus('published', 0)
    const before = bucket.snapshot()
    const res = await send('POST', '/api/lp-index', { slug: WISH, vehicleId: 'other-vehicle', expectedVersion: 1, status: 'draft' })
    expect(res.status).toBe(409)
    const p = await send('PUT', `/api/pricing/${WISH}`, { ...pricing('other-vehicle'), expectedVersion: 0 })
    expect(p.status).toBe(409)
    expect(bucket.snapshot()).toEqual(before)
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
    const htmlBefore = (await listingOf(bucket)).rows[0].htmlKey
    expect((await send('PUT', `/api/pricing/${WISH}`, body())).status).toBe(200)
    expect(await detail()).toContain('¥599,000')
    const r = (await listingOf(bucket)).rows[0]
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
    expect(bucket.objects.has(LISTING_KEY)).toBe(false)
    expect((await app.request(`/public/${WISH}`, {}, env())).status).toBe(503) // 一覧がまだ無い（移行前）
  })

  it('新しい車: 下書きの間に価格を一度保存すれば、初回の公開から価格が出る（入れ直し不要）', async () => {
    await bucket.put(LISTING_KEY, JSON.stringify({ version: 1, rows: [] }))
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

describe('停止スイッチ（V2m）', () => {
  it('ADMIN_WRITES=off で書き込みの道は全部 503 で R2 が変わらず、配信・読み取りは 200', async () => {
    await seed(bucket, [row(WISH)])
    const off = env({ ADMIN_WRITES: 'off' })
    const before = bucket.snapshot()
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
    expect(bucket.snapshot()).toEqual(before)
    expect((await app.request(`/public/${WISH}`, {}, off)).status).toBe(200)
    expect((await app.request('/', {}, off)).status).toBe(200)
    expect((await send('GET', `/api/lp-index/${WISH}`, undefined, h, off)).status).toBe(200)
  })
})

describe('音声（V2o）', () => {
  it('金額の無い原稿で再生成 → その1操作で公開ページの音声が新しくなり、古い音声は公開側で 404', async () => {
    await seed(bucket, [row(WISH, { audioKey: `audio/${WISH}.mp3` })])
    await bucket.put(`audio/${WISH}.mp3`, 'old')
    expect((await app.request(`/api/image/audio/${WISH}.mp3`, {}, env())).status).toBe(200)
    const res = await send('POST', '/api/tts', { text: '[calm] ハイトップコーポレーション。', slug: WISH, vehicleId: VID })
    const data = await res.json() as { audioKey: string; publicApplied: boolean; notice: string | null }
    expect(data.publicApplied).toBe(true)
    expect(data.audioKey).toMatch(new RegExp(`^audio/${WISH}/\\d{14}-[a-z0-9]+\\.mp3$`))
    expect((await listingOf(bucket)).rows[0].audioKey).toBe(data.audioKey)
    expect((await app.request(`/api/image/${data.audioKey}`, {}, env())).status).toBe(200)
    expect((await app.request(`/api/image/audio/${WISH}.mp3`, {}, env())).status).toBe(404)
    expect(await (await app.request(`/public/${WISH}`, {}, env())).text()).toContain(data.audioKey)
  })

  it('金額を含む原稿なら公開ページの音声は変わらず、管理画面に1行。管理側の試聴の道では聞ける', async () => {
    await seed(bucket, [row(WISH, { audioKey: `audio/${WISH}/20261101000000-good.mp3` })])
    const res = await send('POST', '/api/tts', { text: '価格は四百九十九万円です。', slug: WISH, vehicleId: VID })
    const data = await res.json() as { audioKey: string; publicApplied: boolean; notice: string }
    expect(data.publicApplied).toBe(false)
    expect(data.notice).toBe('金額を読んでいるので公開ページの音声は変えていません')
    expect((await listingOf(bucket)).rows[0].audioKey).toBe(`audio/${WISH}/20261101000000-good.mp3`)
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
    expect(bucket.objects.has(`lp/${WISH}/1-publx0.html`)).toBe(true)
    // ②（車両データの印）で失敗した時のやり直し: 同じ片付けをもう一度送っても状態は片付けのまま
    expect((await send('POST', '/api/lp-index', { slug: WISH, vehicleId: VID, expectedVersion: 2, status: 'archived' }, staff)).status).toBe(200)
    expect((await send('DELETE', `/api/admin/vehicle/${WISH}`, undefined, staff)).status).toBe(403)
    expect((await send('GET', '/api/admin/owner', undefined, staff)).status).toBe(403)
    expect((await send('GET', '/api/admin/owner', undefined, await auth())).status).toBe(200)
    expect((await app.request(`/api/admin/vehicle/${WISH}`, { method: 'DELETE', headers: { 'X-Admin-API-Key': ADMIN_KEY } }, env())).status).toBe(401)
    const owner = await send('DELETE', `/api/admin/vehicle/${WISH}`, undefined, await auth())
    expect(owner.status).toBe(200)
    expect(bucket.objects.has(`lp/${WISH}/1-publx0.html`)).toBe(false)
    expect((await listingOf(bucket)).rows).toEqual([])
    expect(JSON.parse(await bucket.objects.get(PRICING_KEY)!.text()).bySlug[WISH]).toBeUndefined()
    // 一度も公開していない車（行が無い）の完全な削除も通る（公開先に何も無い）
    expect((await send('DELETE', '/api/admin/vehicle/never-listed-car-x1', undefined, await auth())).status).toBe(200)
  })
})

describe('分類の維持（V2b）と自動の振り分け', () => {
  it('公開で自動の分類が付き、売約・再公開でも消えない。手で直した値は自動より優先', async () => {
    await send('POST', '/api/lp-index', {}) // 形の悪い要求は 400 で何も書かない
    await putStatus('published', 0, fixture(WISH), { entry: { name: 'Chevrolet Corvette', nameJa: 'シボレー コルベット', year: 1963, heroUrl: '' }, publishedSpec: spec({ year: 1963 }) })
    const read = async () => JSON.parse(await bucket.objects.get(CATEGORIES_KEY)!.text()).bySlug[WISH]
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
    await seed(bucket, [row(WISH)])
    const res = await app.request('/api/admin/lp/create', {
      method: 'POST',
      headers: { 'X-Admin-API-Key': ADMIN_KEY, 'content-type': 'application/json' },
      body: JSON.stringify({ vehicleId: 'someone-else', slug: WISH, basicInfo: { name: 'X' }, photos: [{ url: 'https://x/a.webp', tag: 'hero', order: 0, id: '1' }], skipTts: true }),
    }, env())
    expect(res.status).toBe(409)
    expect([...bucket.objects.keys()].some((k) => /^lp\/[^/]+\.html$/.test(k))).toBe(false)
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

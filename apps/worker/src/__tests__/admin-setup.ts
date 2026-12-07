import { afterEach, beforeEach, expect, vi } from 'vitest'
import app from '../index'
import { resetJwksCacheForTest } from '../auth'
import { setClockForTest } from '../env'
import { LISTING_KEY } from '../listing'
import { readPricing } from '../pricing'
import { FakeR2Bucket, jwksFetcher, makeSigner, validClaims, type TestSigner } from './helpers'
import { fixture, makeEnv, spec, WISH } from './seed'

// 管理画面の窓口の試験の共通部分（admin.test.ts・admin-more.test.ts）
export const NOW = Date.parse('2026-12-06T03:00:00Z')
export const VID = `veh-${WISH.slice(0, 12)}`

// 試験ごとに作り直す（beforeEach）。読む側は t.bucket のように使う
export const t = { bucket: new FakeR2Bucket(), signer: null as unknown as TestSigner, ttsCalls: 0,
  // 偽の Firestore: 車両データの編集番号（null は番号の無い車）・返す状態・届いた要求
  editRev: 0 as number | null, firestoreStatus: 200, firestoreCalls: [] as Array<{ url: string; authorization: string | null }> }

export function setupAdminTests() {
beforeEach(async () => {
  resetJwksCacheForTest()
  setClockForTest(() => NOW)
  t.bucket = new FakeR2Bucket()
  t.bucket.clock = () => NOW
  // 一覧は移行で先に置かれている（無い時の更新は 503 で断る）
  await t.bucket.put(LISTING_KEY, JSON.stringify({ version: 1, rows: [] }))
  t.signer = await makeSigner()
  t.ttsCalls = 0
  t.editRev = 0
  t.firestoreStatus = 200
  t.firestoreCalls = []
  resetTried()
  const jwks = jwksFetcher(t.signer.jwks)
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input)
    if (url.includes('securetoken@system.gserviceaccount.com')) return jwks(url)
    if (url.startsWith('https://api.elevenlabs.io/')) {
      t.ttsCalls++
      return new Response(new Uint8Array([0x49, 0x44, 0x33, 1, 2, 3]), { headers: { 'content-type': 'audio/mpeg' } })
    }
    if (url.startsWith('https://firestore.googleapis.com/')) {
      t.firestoreCalls.push({ url, authorization: new Headers(init?.headers).get('authorization') })
      if (t.firestoreStatus !== 200) return new Response('{}', { status: t.firestoreStatus })
      return Response.json({ name: `projects/hitoplp/databases/(default)/documents/vehiclesV2/${VID}`, ...(t.editRev === null ? {} : { fields: { editRev: { integerValue: String(t.editRev) } } }) })
    }
    throw new Error(`試験中は外へ通信しない: ${url}`)
  }))
})
afterEach(() => {
  vi.unstubAllGlobals()
  setClockForTest(null)
})
}

const nowSec = () => Math.floor(Date.now() / 1000) // トークンの期限は本物の時計で確かめられる
export async function auth(uid?: string): Promise<Record<string, string>> {
  const token = await t.signer.sign(validClaims(nowSec(), uid ? { sub: uid, user_id: uid } : {}))
  return { Authorization: `Bearer ${token}`, 'content-type': 'application/json' }
}
export const env = (o: Record<string, string> = {}) => makeEnv(t.bucket, { ELEVENLABS_API_KEY: 'k', ELEVENLABS_VOICE_ID: 'v', ...o })
export const send = async (method: string, path: string, body?: unknown, headers?: Record<string, string>, e = env()) =>
  app.request(path, { method, headers: headers ?? (await auth()), ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }) }, e)

const pricingVersion = async () => (await readPricing(t.bucket.asR2()).catch(() => null))?.doc.bySlug[WISH]?.version ?? 0

const tried = new Map<string, number>()
export const resetTried = () => tried.clear()

// 管理画面の公開・売約と同じ手順: 新しい名前に本文を書く → 読んだ版を付けて一覧を更新
export async function putStatus(status: 'published' | 'sold' | 'draft' | 'archived', expectedVersion: number, html = fixture(WISH), over: Record<string, unknown> = {}) {
  const listed = status === 'published' || status === 'sold'
  // 本文の名前は新しく作る時だけ書ける。同じ版を2回試す試験のため、2回目からは名前の末尾を変える
  const n = (tried.get(`${status}${expectedVersion}`) ?? 0) + 1
  tried.set(`${status}${expectedVersion}`, n)
  const htmlKey = `lp/${WISH}/${expectedVersion + 1}-${status.slice(0, 4)}x${expectedVersion}${n > 1 ? `r${n}` : ''}.html`
  if (listed) {
    const up = await app.request(`/api/upload/${htmlKey}`, { method: 'PUT', headers: { ...(await auth()), 'content-type': 'text/html' }, body: html }, env())
    expect(up.status).toBe(200)
  }
  return send('POST', '/api/lp-index', {
    slug: WISH, vehicleId: VID, expectedVersion, status,
    ...(listed ? { htmlKey, entry: { name: 'Toyota Wish 1.8S', nameJa: 'トヨタ ウィッシュ 1.8S', year: 2009, heroUrl: '' }, publishedSpec: spec(),
      expectedEditRev: t.editRev ?? 0, expectedPricingVersion: await pricingVersion() } : {}),
    ...over,
  })
}


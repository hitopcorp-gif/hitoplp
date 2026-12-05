import { describe, expect, it } from 'vitest'
import app from '../index'
import { PRICING_KEY, effectivePrice } from '../pricing'
import { hasMoney, replaceMoneyInBody } from '../money'
import { rewriteLp } from '../lp-rewrite'
import { readFlags } from '../flags'
import { fixture, listingOf, pricing, row, spec, WISH } from './seed'
import { env, putStatus, send, setupAdminTests, t, VID } from './admin-setup'

setupAdminTests()

// 点検（Codex 1巡目）で出た取り違え・漏れの再発防止
describe('公開状態の取り違えを防ぐ', () => {
  it('版 0 を読んだ古い画面からの片付けは、その間に別の画面で公開されていれば 409 で何も変わらない', async () => {
    await putStatus('published', 0)
    const before = t.bucket.snapshot()
    const res = await send('POST', '/api/lp-index', { slug: WISH, vehicleId: VID, expectedVersion: 0, status: 'archived' })
    expect(res.status).toBe(409)
    expect(t.bucket.snapshot()).toEqual(before)
  })

  it('一度も公開していない車（行が無い・同じURLの行は別の車）の片付けは、書かずに通る', async () => {
    const before = t.bucket.snapshot()
    expect((await send('POST', '/api/lp-index', { slug: WISH, vehicleId: VID, expectedVersion: 0, status: 'archived' })).status).toBe(200)
    expect(t.bucket.snapshot()).toEqual(before)
    await putStatus('published', 0)
    expect((await send('POST', '/api/lp-index', { slug: WISH, vehicleId: 'another-car', expectedVersion: 0, status: 'archived' })).status).toBe(200)
    expect((await listingOf(t.bucket)).rows[0]).toMatchObject({ vehicleId: VID, status: 'published' })
  })

  it('古い画面が覚えていた旧い音声で、再生成した新しい音声を上書きしない', async () => {
    const put = async (k: string) => t.bucket.put(k, 'mp3', { customMetadata: { moneyFree: '1' } })
    await put(`audio/${WISH}/20261201000000-aaaa.mp3`)
    await put(`audio/${WISH}/20261205000000-bbbb.mp3`)
    await putStatus('published', 0, fixture(WISH), { audioKey: `audio/${WISH}/20261205000000-bbbb.mp3` })
    await putStatus('sold', 1, fixture(WISH), { audioKey: `audio/${WISH}/20261201000000-aaaa.mp3` })
    expect((await listingOf(t.bucket)).rows[0].audioKey).toBe(`audio/${WISH}/20261205000000-bbbb.mp3`)
  })

  it('価格ファイルが壊れていても、公開状態は読めて操作が止まらない', async () => {
    await putStatus('published', 0)
    await t.bucket.put(PRICING_KEY, '{broken')
    const res = await send('GET', `/api/lp-index/${WISH}`)
    expect(res.status).toBe(200)
    expect((await res.json() as { listingVersion: number }).listingVersion).toBe(1)
  })
})

describe('価格の表示条件', () => {
  const body = (over: Record<string, unknown> = {}) => {
    const { version: _v, updatedAt: _u, pricedSpec: _p, ...rest } = pricing(VID)
    return { ...rest, expectedVersion: 0, ...over }
  }

  it('走行距離か車検が空なら総額を出さない。仕様区分は車名にエンジン・ミッション・駆動を添える', () => {
    const r = row(WISH, { publishedSpec: spec({ mileage: '' }) })
    expect(effectivePrice(pricing(r.vehicleId), r, Date.UTC(2026, 11, 6)).kind).toBe('none')
    const ok = row(WISH, { publishedSpec: spec({ engine: '1.8L', transmission: 'AT', drive: 'FWD' }) })
    const html = rewriteLp(fixture(WISH), { row: ok, price: effectivePrice(pricing(ok.vehicleId), ok, Date.UTC(2026, 11, 6)), flags: readFlags({}), categoryUrl: null, year: 2026 })
    expect(html).toContain('Toyota Wish 1.8S（1.8L・AT・FWD）')
  })

  it('下書きに戻した車で修復歴を直して価格を保存すると、その値で記録され、再公開で価格が止まらない', async () => {
    await putStatus('published', 0)
    await putStatus('draft', 1)
    const res = await send('PUT', `/api/pricing/${WISH}`, body({ currentSpec: { year: 2009, hasRepairHistory: true } }))
    expect((await res.json() as { shown: unknown }).shown).toBeNull()
    await putStatus('published', 2, fixture(WISH), { publishedSpec: spec({ hasRepairHistory: true }) })
    expect(await (await app.request(`/public/${WISH}`, {}, env())).text()).toContain('¥599,000')
  })

  it('公開中の車の価格保存は、実際に詳細に出るかを返す', async () => {
    await putStatus('published', 0)
    expect((await (await send('PUT', `/api/pricing/${WISH}`, body())).json() as { shown: unknown }).shown).toBe(true)
    expect((await (await send('PUT', `/api/pricing/${WISH}`, body({ expectedVersion: 1, bodyPriceYen: null }))).json() as { shown: unknown }).shown).toBe(false)
  })
})

describe('金額と音声の漏れ', () => {
  it('「468万」のように円の付かない金額も見つけ、走行距離などは見つけない', () => {
    for (const s of ['468万', '総額468万で', '49.9万！']) expect(hasMoney(s), s).toBe(true)
    for (const s of ['6.5万km', '10万キロ', '3万台', '1万回']) expect(hasMoney(s), s).toBe(false)
    expect(replaceMoneyInBody('<p>お値段は468万です</p>')).not.toContain('468万')
  })

  it('本文に音声の部品が無い車でも、後から付いた音声を押した時だけ読む小さなボタンで出す', () => {
    const raw = fixture(WISH).replace('<!-- Audio Player Styles -->', '').replace(/new Audio\(/g, 'noAudio(')
    const html = rewriteLp(raw, { row: row(WISH, { audioKey: `audio/${WISH}/20261201000000-abcd.mp3` }), price: { kind: 'none', reason: 'no-pricing' }, flags: readFlags({}), categoryUrl: null, year: 2026 })
    expect(html).toContain('id="hx-audio"')
    expect(html.match(/new Audio\(/g)?.length).toBe(1)
    expect(html).toContain('function au(){if(!a){a=new Audio(src)')
  })
})

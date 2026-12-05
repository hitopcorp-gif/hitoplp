import { describe, expect, it } from 'vitest'
import app from '../index'
import { PRICING_KEY, effectivePrice } from '../pricing'
import { hasMoney, replaceMoneyInBody } from '../money'
import { rewriteLp } from '../lp-rewrite'
import { readFlags } from '../flags'
import { fixture, listingOf, pricing, row, spec, WISH } from './seed'
import { auth, env, NOW, putStatus, send, setupAdminTests, t, VID } from './admin-setup'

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

  it('一度も公開していない車の片付けは本文の無い印を残し、古い画面からの初回公開（版 0）を 409 で断る', async () => {
    // 下書きへ戻すのは書かずに通る
    const before = t.bucket.snapshot()
    expect((await send('POST', '/api/lp-index', { slug: WISH, vehicleId: VID, expectedVersion: 0, status: 'draft' })).status).toBe(200)
    expect(t.bucket.snapshot()).toEqual(before)
    const res = await send('POST', '/api/lp-index', { slug: WISH, vehicleId: VID, expectedVersion: 0, status: 'archived' })
    expect(res.status).toBe(200)
    expect((await listingOf(t.bucket)).rows[0]).toMatchObject({ slug: WISH, vehicleId: VID, status: 'archived', htmlKey: '', listingVersion: 1 })
    // 片付けのやり直し（版 1）も通る。公開ページは 404 のまま
    expect((await send('POST', '/api/lp-index', { slug: WISH, vehicleId: VID, expectedVersion: 1, status: 'archived' })).status).toBe(200)
    expect((await app.request(`/public/${WISH}`, {}, env())).status).toBe(404)
    expect((await app.request('/sitemap.xml', {}, env())).status).toBe(200)
    // 片付ける前に開いていた古い画面（版 0）からの公開は断られる
    expect((await putStatus('published', 0)).status).toBe(409)
    // 今の版でも、片付けた車は社長が戻すまで公開できない（片付けの途中で車両データの保存が失敗した画面からも）
    expect((await putStatus('published', 2)).status).toBe(409)
    const restore = (who: Record<string, string>) => app.request(`/api/admin/vehicle/${WISH}/restore`, {
      method: 'POST', headers: { ...who, 'content-type': 'application/json' }, body: JSON.stringify({ vehicleId: VID }),
    }, env())
    expect((await restore(await auth('staff-uid-2'))).status).toBe(403)
    const back = await restore(await auth())
    expect(await back.json()).toMatchObject({ ok: true, listingVersion: 3 })
    expect((await listingOf(t.bucket)).rows[0]).toMatchObject({ status: 'draft', htmlKey: '' })
    expect((await putStatus('published', 3)).status).toBe(200)
    expect((await putStatus('archived', 4)).status).toBe(200)
    // 社長の完全な削除で印も消える
    expect((await send('DELETE', `/api/admin/vehicle/${WISH}?vehicleId=${VID}`, undefined, await auth())).status).toBe(200)
    expect((await listingOf(t.bucket)).rows).toEqual([])
  })

  it('完全な削除の途中（印のある行）は、戻す・公開・別の完全な削除を断り、止まった削除は10分後にやり直せる', async () => {
    await putStatus('published', 0)
    await putStatus('archived', 1)
    const doc = await listingOf(t.bucket)
    const mark = (iso: string) => t.bucket.put('lp/v2/index.json', JSON.stringify({ ...doc, rows: doc.rows.map((r) => ({ ...r, purging: `${iso} x` })) }))
    await mark(new Date(NOW).toISOString())
    const owner = await auth()
    const restore = await app.request(`/api/admin/vehicle/${WISH}/restore`, { method: 'POST', headers: { ...owner, 'content-type': 'application/json' }, body: JSON.stringify({ vehicleId: VID }) }, env())
    expect(restore.status).toBe(409)
    expect((await putStatus('archived', 2)).status).toBe(409)
    expect((await send('DELETE', `/api/admin/vehicle/${WISH}?vehicleId=${VID}`, undefined, owner)).status).toBe(409)
    expect(t.bucket.objects.has(`lp/${WISH}/1-publx0.html`)).toBe(true)
    await mark(new Date(NOW - 11 * 60 * 1000).toISOString())
    expect((await send('DELETE', `/api/admin/vehicle/${WISH}?vehicleId=${VID}`, undefined, owner)).status).toBe(200)
    expect((await listingOf(t.bucket)).rows).toEqual([])
  })

  it('削除の途中で印が別の削除に替わったら、一覧を取った後のファイルは消さずに止まる', async () => {
    await putStatus('published', 0)
    await putStatus('archived', 1)
    const list = t.bucket.list.bind(t.bucket)
    // 1回目の一覧取得の直後に、別の削除が印を付け替えた状態を作る
    t.bucket.list = async (o) => {
      const page = await list(o)
      const doc = await listingOf(t.bucket)
      await t.bucket.put('lp/v2/index.json', JSON.stringify({ ...doc, rows: doc.rows.map((r) => ({ ...r, purging: 'taken over' })) }))
      return page
    }
    expect((await send('DELETE', `/api/admin/vehicle/${WISH}?vehicleId=${VID}`, undefined, await auth())).status).toBe(409)
    expect(t.bucket.objects.has(`lp/${WISH}/1-publx0.html`)).toBe(true)
  })

  it('同じURLの行が別の車のものなら、片付けは書かずに通る', async () => {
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
    // 主な仕様区分（エンジン・ミッション・駆動のどれも無い）が欠けても出さない
    const noClass = row(WISH, { publishedSpec: spec({ transmission: undefined }) })
    expect(effectivePrice(pricing(noClass.vehicleId), noClass, Date.UTC(2026, 11, 6)).kind).toBe('none')
    // メーター交換車は、交換前後の距離が無ければ出さない
    const meter = row(WISH, { vehicleId: VID, publishedSpec: spec({ mileage: '3万km（メーター交換）' }) })
    expect(effectivePrice(pricing(VID), meter, Date.UTC(2026, 11, 6)).kind).toBe('none')
    const meterOk = { ...pricing(VID), adItems: { ...pricing(VID).adItems, meterNote: '交換前 12万km・交換後 3万km' } }
    expect(effectivePrice(meterOk, meter, Date.UTC(2026, 11, 6)).kind).toBe('valid')
    const meterHalf = { ...pricing(VID), adItems: { ...pricing(VID).adItems, meterNote: '交換後3万km' } }
    expect(effectivePrice(meterHalf, meter, Date.UTC(2026, 11, 6)).kind).toBe('none')
    // 保証「あり」は期間と距離が要る
    const w = (detail: string) => ({ ...pricing(VID), adItems: { ...pricing(VID).adItems, warranty: { has: true, detail } } })
    const r2 = row(WISH, { vehicleId: VID, publishedSpec: spec() })
    for (const d of ['保証付き', '3か月', '3,000km', '3か月・修理回数無制限', '3か月・走行時の修理無制限']) expect(effectivePrice(w(d), r2, Date.UTC(2026, 11, 6)).kind, d).toBe('none')
    for (const d of ['半年・走行距離無制限', '1年 10,000km']) expect(effectivePrice(w(d), r2, Date.UTC(2026, 11, 6)).kind, d).toBe('valid')
    expect(effectivePrice(w('3か月または3,000km'), r2, Date.UTC(2026, 11, 6)).kind).toBe('valid')
    const ok = row(WISH, { publishedSpec: spec({ engine: '1.8L', transmission: 'AT', drive: 'FWD' }) })
    const html = rewriteLp(fixture(WISH), { row: ok, price: effectivePrice(pricing(ok.vehicleId), ok, Date.UTC(2026, 11, 6)), flags: readFlags({}), categoryUrl: null, year: 2026 })
    expect(html).toContain('Toyota Wish 1.8S（1.8L・AT・FWD）')
    // 車台番号を全桁貼っても、出すのは下3桁だけ
    const full = { ...pricing(ok.vehicleId), adItems: { ...pricing(ok.vehicleId).adItems, chassisLast3: 'ZNE100123456' } }
    const html2 = rewriteLp(fixture(WISH), { row: ok, price: effectivePrice(full, ok, Date.UTC(2026, 11, 6)), flags: readFlags({}), categoryUrl: null, year: 2026 })
    expect(html2).not.toContain('ZNE10')
    expect(html2).toContain('456')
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
    for (const s of ['468万', '総額468万で', '49.9万！', '468万5000', '468万5千', '468万 5,000で', '468万五千', '四百六十八万五千', '価格は四百六十八万', '走行距離も少なく価格は468万']) expect(hasMoney(s), s).toBe(true)
    for (const s of ['6.5万km', '10万キロ', '3万台', '1万回', '3万5000km', '3万5千キロ', '1万2000回', '3万5,000km', '走行3万5000', '走行距離：13万', '万一の故障', '走行距離はおよそ3万', '走行距離は納車当時の記録によるとおよそ3万']) expect(hasMoney(s), s).toBe(false)
    expect(replaceMoneyInBody('3万5,000km')).toBe('3万5,000km')
    // 仕様欄の走行距離は単位が無くても残る（配信時の書き換え）
    const html = fixture(WISH).replace(/(<span class="sp-k[^"]*">走行距離<\/span><span class="sp-v">)[^<]*/, '$13万5000')
    const r = row(WISH, { publishedSpec: spec() })
    const out = rewriteLp(html, { row: r, price: { kind: 'ask', reason: 'ask' }, flags: readFlags({}), categoryUrl: null, year: 2026 })
    expect(out).toContain('<span class="sp-v">3万5000</span>')
    // 仕様欄でも「円」の付いた金額は外す
    const html2 = fixture(WISH).replace(/(<span class="sp-k[^"]*">エンジン<\/span><span class="sp-v">)[^<]*/, '$1V8（オプション50万）')
    const out2 = rewriteLp(html2, { row: r, price: { kind: 'ask', reason: 'ask' }, flags: readFlags({}), categoryUrl: null, year: 2026 })
    expect(out2).not.toContain('50万')
    expect(replaceMoneyInBody('総額468万5000です')).toBe('総額価格欄の金額です')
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

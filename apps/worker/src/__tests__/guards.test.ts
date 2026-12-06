import { describe, expect, it } from 'vitest'
import app from '../index'
import { PRICING_KEY, effectivePrice } from '../pricing'
import { hasMoney, narrationHasMoney } from '../money'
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
    // 完全に削除した車は、遅れて届いた初回公開（版 0）も「戻す」も断られる
    expect((await putStatus('published', 0)).status).toBe(409)
    expect((await restore(await auth())).status).toBe(409)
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

  it('同じURLを別の車が使っていても、完全に削除した車は記録され、遅れた初回公開を断る', async () => {
    await putStatus('published', 0)
    const before = (await listingOf(t.bucket)).rows[0]
    const del = await send('DELETE', `/api/admin/vehicle/${WISH}?vehicleId=other-car`, undefined, await auth())
    expect(del.status).toBe(200)
    expect((await listingOf(t.bucket)).purged).toContain('other-car')
    expect((await listingOf(t.bucket)).rows[0]).toMatchObject({ vehicleId: before.vehicleId, status: 'published' })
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
    // メーター交換車は、交換前・交換後の距離の欄が両方入っていなければ出さない。
    // 走行距離の文に「メーター交換」とあるのに交換を選んでいない時も出さない
    const meter = row(WISH, { vehicleId: VID, publishedSpec: spec({ mileage: '3万km（メーター交換）' }) })
    const m = (exchanged: boolean, before: string, after: string) => ({ ...pricing(VID), adItems: { ...pricing(VID).adItems, meter: { exchanged, before, after } } })
    expect(effectivePrice(pricing(VID), meter, Date.UTC(2026, 11, 6)).kind).toBe('none')
    expect(effectivePrice(m(true, '', '3万km'), meter, Date.UTC(2026, 11, 6)).kind).toBe('none')
    const meterOk = m(true, '12万km', '3万km')
    expect(effectivePrice(meterOk, meter, Date.UTC(2026, 11, 6)).kind).toBe('valid')
    const meterHtml = rewriteLp(fixture(WISH), { row: meter, price: effectivePrice(meterOk, meter, Date.UTC(2026, 11, 6)), flags: readFlags({}), categoryUrl: null, year: 2026 })
    expect(meterHtml).toContain('交換前 12万km・交換後 3万km')
    // 保証「あり」は保証期間と保証走行距離の欄が両方要る
    const w = (period: string, distance: string) => ({ ...pricing(VID), adItems: { ...pricing(VID).adItems, warranty: { has: true, period, distance } } })
    const r2 = row(WISH, { vehicleId: VID, publishedSpec: spec() })
    expect(effectivePrice(w('3か月', ''), r2, Date.UTC(2026, 11, 6)).kind).toBe('none')
    expect(effectivePrice(w('', '3,000km'), r2, Date.UTC(2026, 11, 6)).kind).toBe('none')
    const wOk = w('3か月', '3,000km')
    expect(effectivePrice(wOk, r2, Date.UTC(2026, 11, 6)).kind).toBe('valid')
    expect(rewriteLp(fixture(WISH), { row: r2, price: effectivePrice(wOk, r2, Date.UTC(2026, 11, 6)), flags: readFlags({}), categoryUrl: null, year: 2026 }))
      .toContain('保証付き（保証期間 3か月・保証走行距離 3,000km）')
    // 価格欄に再掲する仕様（エンジン欄など）にある「円」付きの金額も置き換える
    const optRow = row(WISH, { vehicleId: VID, publishedSpec: spec({ engine: 'V8（オプション50万円）' }) })
    expect(rewriteLp(fixture(WISH), { row: optRow, price: effectivePrice(pricing(VID), optRow, Date.UTC(2026, 11, 6)), flags: readFlags({}), categoryUrl: null, year: 2026 }))
      .not.toContain('50万円')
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
  it('読み上げ原稿では円の付かない金額も金額とみなす（公開音声に付けない側に倒す）', () => {
    for (const s of ['468万', '総額468万で', '49.9万！', '468万5000', '468万5千', '468万五千', '四百六十八万五千', '価格は四百六十八万']) expect(hasMoney(s), s).toBe(true)
    for (const s of ['6.5万km', '10万キロ', '3万台', '1万回', '3万5000km', '1万2000回', '万一の故障']) expect(hasMoney(s), s).toBe(false)
  })

  it('配信の説明文は本文から作らず決まった型から作る。本文は「¥」「円」付きだけを置き換え、走行距離は壊さない', () => {
    const r = row(WISH, { publishedSpec: spec() })
    const ask = { kind: 'ask' as const, reason: 'ask' }
    // 保存済みの説明文に旧価格（円なし・円あり）があっても、meta・og・twitter・JSON-LD には出ない
    const html = fixture(WISH)
      .replace(/(<meta name="description" content=")[^"]*/, '$1お値段468万5000の特選車。¥499,000')
      .replace(/(<meta property="og:description" content=")[^"]*/, '$1総額四百六十八万')
      .replace(/(<span class="sp-k[^"]*">走行距離<\/span><span class="sp-v">)[^<]*/, '$13万5000')
    const out = rewriteLp(html, { row: r, price: ask, flags: readFlags({}), categoryUrl: null, year: 2026 })
    const metas = [...out.matchAll(/<meta (?:name|property)="(?:description|og:description|twitter:description)" content="([^"]*)"/g)].map((m) => m[1])
    expect(metas.length).toBeGreaterThan(0)
    for (const m of metas) {
      expect(m).toContain('価格はお問い合わせください')
      expect(m).not.toMatch(/468|四百|499/)
    }
    const ld = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(out)?.[1] ?? ''
    expect(ld).not.toMatch(/468|四百|499,000/)
    expect(out).not.toContain('¥499,000')
    expect(out).toContain('<span class="sp-v">3万5000</span>')
  })

  it('原稿は走行距離の後や億でも、単位の無い金額を金額とみなす', () => {
    for (const s of ['総額は1億です', '走行距離も少なめで今回は468万です', '四百六十八万です']) expect(narrationHasMoney(s), s).toBe(true)
    for (const s of ['走行距離は3万キロです', '6.5万kmの車です']) expect(narrationHasMoney(s), s).toBe(false)
  })

  it('走行距離の欄に金額が混じる車・説明文に「\"」がある車でも、説明文と JSON-LD に旧価格を出さない', () => {
    const r = row(WISH, { publishedSpec: { ...spec(), mileage: '6.5万km（旧総額499,000円）' } })
    const html = fixture(WISH).replace(/(<meta name="description" content=")[^"]*/, '$1特選 "WISH" 旧価格468万')
    const out = rewriteLp(html, { row: r, price: { kind: 'ask', reason: 'ask' }, flags: readFlags({}), categoryUrl: null, year: 2026 })
    const head = out.slice(0, out.indexOf('</head>'))
    expect(head).not.toMatch(/468|499/)
    expect(head).toContain('価格はお問い合わせください')
    expect(out).not.toMatch(/WISH" 旧価格/)
  })

  it('説明文に改行が入っていても、meta を丸ごと定型文に置き換える', () => {
    const html = fixture(WISH).replace(/(<meta name="description" content=")[^"]*/, '$11行目\n旧価格468万')
    const out = rewriteLp(html, { row: row(WISH, { publishedSpec: spec() }), price: { kind: 'ask', reason: 'ask' }, flags: readFlags({}), categoryUrl: null, year: 2026 })
    expect(out.slice(0, out.indexOf('</head>'))).not.toMatch(/468/)
  })

  it('本文に音声の部品が無い車でも、後から付いた音声を押した時だけ読む小さなボタンで出す', () => {
    const raw = fixture(WISH).replace('<!-- Audio Player Styles -->', '').replace(/new Audio\(/g, 'noAudio(')
    const html = rewriteLp(raw, { row: row(WISH, { audioKey: `audio/${WISH}/20261201000000-abcd.mp3` }), price: { kind: 'none', reason: 'no-pricing' }, flags: readFlags({}), categoryUrl: null, year: 2026 })
    expect(html).toContain('id="hx-audio"')
    expect(html.match(/new Audio\(/g)?.length).toBe(1)
    expect(html).toContain('function au(){if(!a){a=new Audio(src)')
  })
})

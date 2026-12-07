import { Hono, type Context } from 'hono'
import { requireOwner, requireStaff } from './auth'
import { requireWritesOn, readFlags } from './flags'
import { isListed, parseSpec, readListing, restoreArchivedRow, updateListing, type ListingChange, type ListingStatus } from './listing'
import { effectivePrice, parsePricingInput, priceStopNotice, readPricing, savePricing } from './pricing'
import { parseCategoryList, readCategories, writeCategories } from './categories'
import { purgeVehicle } from './purge'
import { autoCategories } from './makers'
import { BusyError, ConflictError, JsonUnreadableError } from './r2-json'
import { applyAudioToListing, isPublishableAudio, MONEY_NOTICE, saveAudio, synthesize } from './audio'
import { stripMoneyForSns } from './money'
import { isoFromMs } from './jst'
import { assertSeenVersions, parseSeenVersions, pricingVersionOf, readPricingOrBroken, type SeenVersions } from './publish-version'
import { SLUG_PATTERN } from './upload-policy'
import { SITE } from './site'
import { nowMs, type AppEnv } from './env'

// ── 管理画面（ログインした許可済みの担当者）の窓口 ──
export const adminRoutes = new Hono<AppEnv>()

function failure(c: Context<AppEnv>, e: unknown) {
  if (e instanceof ConflictError || e instanceof BusyError) return c.json({ error: e.message }, 409)
  if (e instanceof JsonUnreadableError) return c.json({ error: e.message }, 503)
  throw e
}

async function jsonBody(c: Context<AppEnv>): Promise<unknown> {
  try {
    return await c.req.json()
  } catch {
    return undefined
  }
}

const badSlug = (slug: string) => !SLUG_PATTERN.test(slug)

// 車両ページを開いた時に読む（その車の今の版・状態）
adminRoutes.get('/api/lp-index/:slug', requireStaff, async (c) => {
  const slug = c.req.param('slug')
  if (badSlug(slug)) return c.json({ error: 'bad slug' }, 400)
  try {
    // 価格ファイルが壊れていても、公開・売約・非公開・片付けは止めない（案内の1行が出ないだけ）
    // 価格が一時的に読めない時は版を返さない（公開・売約だけが 409 になり、非公開・片付けは止めない）
    const failed = { value: false }
    const [listing, pricing] = await Promise.all([readListing(c.env.IMAGES), readPricingOrBroken(c.env.IMAGES).catch((e: unknown) => {
      console.error('pricing read failed:', String(e))
      failed.value = true
      return null
    })])
    if (failed.value) {
      const r = listing.doc.rows.find((x) => x.slug === slug)
      return c.json(r ? { listingVersion: r.listingVersion, status: r.status, vehicleId: r.vehicleId, htmlKey: r.htmlKey, audioKey: r.audioKey ?? null, notice: null } : { listingVersion: 0, status: null })
    }
    const row = listing.doc.rows.find((r) => r.slug === slug)
    const pricingVersion = pricingVersionOf(pricing?.doc ?? null, slug) // 公開の時に expectedPricingVersion で送り返す
    if (!row) return c.json({ listingVersion: 0, status: null, pricingVersion })
    return c.json({
      listingVersion: row.listingVersion, status: row.status, vehicleId: row.vehicleId, htmlKey: row.htmlKey,
      audioKey: row.audioKey ?? null, notice: pricing ? priceStopNotice(pricing.doc.bySlug[slug], row) : null, pricingVersion,
    })
  } catch (e) {
    return failure(c, e)
  }
})

const STATUSES: ListingStatus[] = ['published', 'sold', 'draft', 'archived']

// seen: 公開・売約で画面が読んだ車両データと価格の版（publish-version.ts）
function parseChange(raw: unknown): { ch: ListingChange; seen: SeenVersions | null } | string {
  if (!raw || typeof raw !== 'object') return 'body must be an object'
  const b = raw as Record<string, unknown>
  if (typeof b.slug !== 'string' || badSlug(b.slug)) return 'slug required'
  // 版を付けない更新（旧管理画面）は断る（読み直せば新しい画面になる）
  if (typeof b.expectedVersion !== 'number' || !Number.isInteger(b.expectedVersion) || b.expectedVersion < 0) return 'stale-client'
  if (typeof b.vehicleId !== 'string' || b.vehicleId === '' || b.vehicleId.length > 128) return 'vehicleId required'
  if (!STATUSES.includes(b.status as ListingStatus)) return 'status must be published/sold/draft/archived'
  const ch: ListingChange = { slug: b.slug, vehicleId: b.vehicleId, expectedVersion: b.expectedVersion, status: b.status as ListingStatus }
  if (b.htmlKey !== undefined) {
    if (typeof b.htmlKey !== 'string') return 'htmlKey must be a string'
    ch.htmlKey = b.htmlKey
  }
  if (b.entry !== undefined) {
    const e = b.entry as Record<string, unknown>
    if (!e || typeof e.name !== 'string' || typeof e.nameJa !== 'string' || typeof e.year !== 'number' || typeof e.heroUrl !== 'string') return 'entry'
    if (e.heroUrl !== '' && !e.heroUrl.startsWith('https://')) return 'entry.heroUrl must be https'
    ch.entry = { name: e.name.slice(0, 300), nameJa: e.nameJa.slice(0, 300), year: e.year, heroUrl: e.heroUrl.slice(0, 2000) }
  }
  if (b.publishedSpec !== undefined) {
    const s = parseSpec(b.publishedSpec)
    if (typeof s === 'string') return s
    ch.publishedSpec = s
  }
  if ((ch.status === 'published' || ch.status === 'sold') && (!ch.entry || !ch.publishedSpec)) return 'entry and publishedSpec required to publish'
  if (b.audioKey !== undefined && typeof b.audioKey !== 'string') return 'audioKey must be a string'
  if (typeof b.audioKey === 'string') ch.audioKey = b.audioKey
  if (b.republish === true) ch.onlyIfPublished = true
  if (ch.status !== 'published' && ch.status !== 'sold') return { ch, seen: null }
  const seen = parseSeenVersions(b)
  return seen ? { ch, seen } : 'stale-client'
}

// 公開・売約・非公開・片付け。読んだ版を付けて送る。違えば 409（R2 は変わらない）。
// 本文を書き出す公開・売約は、車両データ（expectedEditRev）と価格（expectedPricingVersion）の版も照らす
adminRoutes.post('/api/lp-index', requireWritesOn, requireStaff, async (c) => {
  const parsed = parseChange(await jsonBody(c))
  if (parsed === 'stale-client') return c.json({ error: '他の画面で公開状態が変わりました。読み直してください。' }, 409)
  if (typeof parsed === 'string') return c.json({ error: parsed }, 400)
  const { ch, seen } = parsed
  // 道具の鍵では車両データを読めず、版を確かめられない。公開は管理画面のログインからだけ受ける
  if (seen && c.req.header('X-Admin-API-Key') !== undefined) return c.json({ error: '公開・売約は、管理画面の「公開する」「売約済み」から行ってください。' }, 403)
  const check = seen ? () => assertSeenVersions(c.env, c.req.header('Authorization') ?? '', ch, seen) : undefined
  const now = nowMs()
  try {
    if (ch.htmlKey && !(await c.env.IMAGES.head(ch.htmlKey))) return c.json({ error: '本文が保存されていません。もう一度お試しください。' }, 400)
    if (ch.audioKey && !(await isPublishableAudio(c.env.IMAGES, ch.slug, ch.audioKey))) delete ch.audioKey // 確かめていない音声は付けない
    const { row } = await updateListing(c.env.IMAGES, ch, isoFromMs(now), undefined, check)
    let notice: string | null = null
    if (row.status === 'published' || row.status === 'sold') {
      const flags = readFlags(c.env)
      const cats = autoCategories(row.name, row.nameJa, row.publishedSpec?.year ?? row.year, flags.vintageMaxYear)
      try {
        await writeCategories(c.env.IMAGES, { slug: row.slug, vehicleId: row.vehicleId, categories: cats, manual: false })
      } catch (e) {
        console.error('auto categories failed (publish kept):', String(e))
      }
      const pricing = await readPricing(c.env.IMAGES).catch(() => null)
      notice = pricing ? priceStopNotice(pricing.doc.bySlug[row.slug], row) : null
    }
    return c.json({ ok: true, listingVersion: row.listingVersion, status: row.status, notice })
  } catch (e) {
    return failure(c, e)
  }
})

// ── 価格（認証つき。外からは読めない）──
adminRoutes.get('/api/pricing/:slug', requireStaff, async (c) => {
  const slug = c.req.param('slug')
  if (badSlug(slug)) return c.json({ error: 'bad slug' }, 400)
  try {
    const entry = (await readPricing(c.env.IMAGES)).doc.bySlug[slug]
    const monthlyFees = readFlags(c.env).monthlyFees // on の時だけ、価格欄に自動車税の年額の欄を出す
    return c.json(entry ? { pricing: entry, monthlyFees } : { pricing: null, version: 0, monthlyFees })
  } catch (e) {
    return failure(c, e)
  }
})

adminRoutes.put('/api/pricing/:slug', requireWritesOn, requireStaff, async (c) => {
  const slug = c.req.param('slug')
  if (badSlug(slug)) return c.json({ error: 'bad slug' }, 400)
  const body = (await jsonBody(c)) as Record<string, unknown> | undefined
  const input = parsePricingInput(body)
  if (typeof input === 'string') return c.json({ error: input }, 400)
  const expected = body?.expectedVersion
  if (typeof expected !== 'number' || !Number.isInteger(expected) || expected < 0) {
    return c.json({ error: '他の画面で価格が更新されました。読み直してください。' }, 409)
  }
  const spec = body?.currentSpec as { year?: unknown; hasRepairHistory?: unknown } | undefined
  try {
    const row = (await readListing(c.env.IMAGES).catch((e) => {
      // 一覧がまだ無い時だけ先へ進む（読めない・届かない時は止める）
      if (!(e instanceof JsonUnreadableError) || !String(e.message).includes('がありません')) throw e
      return null
    }))?.doc.rows.find((r) => r.slug === slug) ?? null
    // 価格を保存した時の年式・修復歴（公開中なら本文の仕様欄の値、下書きなら今の基本情報）
    // 公開中・売約は本文の仕様欄の値（画面に出ている値）、下書き・片付けは次の公開で使う今の基本情報
    const listedSpec = row && isListed(row) ? row.publishedSpec : undefined
    const pricedSpec = listedSpec
      ? { year: listedSpec.year, hasRepairHistory: listedSpec.hasRepairHistory }
      : typeof spec?.year === 'number' && typeof spec.hasRepairHistory === 'boolean'
        ? { year: spec.year, hasRepairHistory: spec.hasRepairHistory } : undefined
    const entry = await savePricing(c.env.IMAGES, slug, input, expected, pricedSpec, row?.vehicleId ?? null, isoFromMs(nowMs()))
    // 公開中・売約の車は、保存した値で詳細に価格が出るかを返す（画面の案内を実際の表示に合わせる）
    const shown = row && isListed(row) ? effectivePrice(entry, row, nowMs(), readFlags(c.env).monthlyFees).kind === 'valid' : null
    return c.json({ ok: true, pricing: entry, shown })
  } catch (e) {
    return failure(c, e)
  }
})

// ── 分類を手で直す（直した値は自動の振り分けより優先）──
adminRoutes.get('/api/categories/:slug', requireStaff, async (c) => {
  try {
    const doc = (await readCategories(c.env.IMAGES)).doc
    const slug = c.req.param('slug')
    return c.json({ categories: doc.bySlug[slug] ?? [], manual: (doc.manualSlugs ?? []).includes(slug) })
  } catch (e) {
    return failure(c, e)
  }
})

adminRoutes.put('/api/categories/:slug', requireWritesOn, requireStaff, async (c) => {
  const slug = c.req.param('slug')
  const body = (await jsonBody(c)) as { vehicleId?: unknown; categories?: unknown } | undefined
  const cats = parseCategoryList(body?.categories)
  if (badSlug(slug) || typeof cats === 'string' || typeof body?.vehicleId !== 'string') return c.json({ error: 'bad request' }, 400)
  try {
    const row = (await readListing(c.env.IMAGES)).doc.rows.find((r) => r.slug === slug)
    if (row && row.vehicleId !== body.vehicleId) return c.json({ error: 'このURLは別の車が使っています。' }, 409)
    return c.json({ ok: true, categories: await writeCategories(c.env.IMAGES, { slug, vehicleId: body.vehicleId, categories: cats, manual: true }) })
  } catch (e) {
    return failure(c, e)
  }
})

// ── 音声 ──
// 再生成（今の1操作のまま）。金額の無い原稿なら公開ページの音声もその場で新しくなる
adminRoutes.post('/api/tts', requireWritesOn, requireStaff, async (c) => {
  const b = (await jsonBody(c)) as { text?: unknown; slug?: unknown; kind?: unknown; vehicleId?: unknown } | undefined
  if (typeof b?.text !== 'string' || typeof b.slug !== 'string' || b.text === '') return c.json({ error: 'text and slug required' }, 400)
  if (badSlug(b.slug)) return c.json({ error: 'slug format: [a-z0-9-]+' }, 400)
  if (b.text.length > 5000) return c.json({ error: 'text too long' }, 400)
  const kind = b.kind === 'reel' ? 'reel' : 'lp'
  if (!c.env.ELEVENLABS_API_KEY || !c.env.ELEVENLABS_VOICE_ID) return c.json({ error: 'ElevenLabs not configured' }, 500)
  const audio = await synthesize(c.env, b.text)
  if (!audio) return c.json({ error: 'TTS generation failed' }, 502)
  const now = nowMs()
  const saved = await saveAudio(c.env, b.slug, kind, b.text, audio, now)
  let publicApplied = false
  let publicFailed = false // 公開中の車の一覧を書き換えられなかった（公開ページは前の音声のまま）
  if (kind === 'lp') {
    try {
      publicApplied = await applyAudioToListing(c.env, b.slug, typeof b.vehicleId === 'string' ? b.vehicleId : null, saved, now)
    } catch (e) {
      publicFailed = true
      console.error('audio not applied to listing:', String(e))
    }
  }
  return c.json({
    audioKey: saved.audioKey,
    audioUrl: `${SITE.apiOrigin}/api/admin/audio/${saved.audioKey}`,
    publicApplied,
    notice: kind === 'lp' && !saved.moneyFree
      ? MONEY_NOTICE
      : publicFailed ? '音声は作れましたが、公開ページへの反映に失敗しました。もう一度「再生成」を押してください。' : null,
  })
})

// 試聴・リール音声のダウンロード（担当者用。全ての音声を取れる）
adminRoutes.get('/api/admin/audio/:key{.+}', requireStaff, async (c) => {
  const key = c.req.param('key')
  if (!key.startsWith('audio/') || key.includes('..')) return c.notFound()
  const obj = await c.env.IMAGES.get(key)
  if (!obj) return c.notFound()
  return new Response(obj.body, { headers: { 'content-type': 'audio/mpeg', 'cache-control': 'private, no-store' } })
})

// SNS 素材のコピー: 保存済みの投稿文からも金額を外す
adminRoutes.post('/api/sns/strip-price', requireStaff, async (c) => {
  const b = (await jsonBody(c)) as { text?: unknown } | undefined
  if (typeof b?.text !== 'string' || b.text.length > 20000) return c.json({ error: 'text required' }, 400)
  return c.json({ text: stripMoneyForSns(b.text) })
})

// 社長のアカウントか（管理画面で「片付けた車」を出すかどうかに使う）
adminRoutes.get('/api/admin/owner', requireOwner, (c) => c.json({ owner: true }))

// ── 完全な削除（社長だけ。片付け済みの車だけ）──
adminRoutes.delete('/api/admin/vehicle/:slug', requireWritesOn, requireOwner, async (c) => {
  const slug = c.req.param('slug')
  if (badSlug(slug)) return c.json({ error: 'bad slug' }, 400)
  const bucket = c.env.IMAGES
  try {
    const vehicleId = c.req.query('vehicleId') ?? ''
    if (!vehicleId) return c.json({ error: 'vehicleId required' }, 400)
    const { filesKept } = await purgeVehicle(bucket, slug, vehicleId, nowMs())
    return c.json({ ok: true, vehicleId, filesKept })
  } catch (e) {
    return failure(c, e)
  }
})

// 片付けた車を戻す（社長だけ）。一覧の行を下書きにする（戻した後は、いつもの公開ボタンでまた出せる）
adminRoutes.post('/api/admin/vehicle/:slug/restore', requireWritesOn, requireOwner, async (c) => {
  const slug = c.req.param('slug')
  if (badSlug(slug)) return c.json({ error: 'bad slug' }, 400)
  const b = (await jsonBody(c)) as { vehicleId?: unknown } | undefined
  if (typeof b?.vehicleId !== 'string' || b.vehicleId === '') return c.json({ error: 'vehicleId required' }, 400)
  try {
    return c.json({ ok: true, listingVersion: await restoreArchivedRow(c.env.IMAGES, slug, b.vehicleId, isoFromMs(nowMs())) })
  } catch (e) {
    return failure(c, e)
  }
})

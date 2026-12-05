import { Hono, type Context } from 'hono'
import { isListed, readListing, type ListingRow } from './listing'
import { readCategories } from './categories'
import { readPricing } from './pricing'
import { readFlags } from './flags'
import { listImage } from './images'
import { renderCategory, renderList, type CategoryKey } from './list-page'
import { renderDetail, renderLegacy, UNAVAILABLE_TEXT, type DetailResult } from './serve'
import { isPublicObjectKey } from './upload-policy'
import { jstParts } from './jst'
import { SITE } from './site'
import { nowMs, type AppEnv } from './env'

// ── 公開側の道（ログインなし）──
// 在庫の詳細・一覧・カテゴリは状態の正（lp/v2/index.json）から作る。読めなければ 503（下書きと取り違えない）。

export const publicRoutes = new Hono<AppEnv>()

const NO_CACHE = 'no-cache, must-revalidate'
const unavailable = (c: Context<AppEnv>) => c.text(UNAVAILABLE_TEXT, 503, { 'Retry-After': '120', 'Cache-Control': 'no-store' })

function detailResponse(c: Context<AppEnv>, res: DetailResult, noindex: boolean): Response {
  if (res.kind === 'unavailable') return unavailable(c)
  if (res.kind === 'not-found') return c.text('Not Found', 404, { 'Cache-Control': NO_CACHE })
  if (res.kind === 'redirect') return c.redirect(res.location, 301)
  const headers: Record<string, string> = { 'content-type': 'text/html; charset=utf-8', 'cache-control': NO_CACHE }
  if (noindex) headers['x-robots-tag'] = 'noindex'
  return new Response(res.html, { headers })
}

async function cardsFor(bucket: R2Bucket, rows: ListingRow[], now: number) {
  return Promise.all(rows.map(async (row) => ({ row, img: await listImage(bucket, row.heroUrl, now) })))
}

publicRoutes.get('/', async (c) => {
  let rows: ListingRow[]
  try {
    rows = (await readListing(c.env.IMAGES)).doc.rows.filter(isListed)
  } catch (e) {
    console.error('listing unreadable (list page):', String(e))
    return unavailable(c)
  }
  const now = nowMs()
  const html = renderList(await cardsFor(c.env.IMAGES, rows, now), readFlags(c.env), jstParts(now).year)
  return c.html(html, 200, { 'Cache-Control': NO_CACHE })
})

async function categoryPage(c: Context<AppEnv>, key: CategoryKey) {
  let rows: ListingRow[]
  let bySlug: Record<string, string[]>
  try {
    const [listing, cats] = await Promise.all([readListing(c.env.IMAGES), readCategories(c.env.IMAGES)])
    rows = listing.doc.rows.filter(isListed)
    bySlug = cats.doc.bySlug // 分類表が「まだ無い」は0台
  } catch (e) {
    console.error(`listing/categories unreadable (${key}):`, String(e))
    return unavailable(c)
  }
  const now = nowMs()
  const hits = rows.filter((r) => (bySlug[r.slug] ?? []).includes(key))
  const html = renderCategory(key, await cardsFor(c.env.IMAGES, hits, now), readFlags(c.env), jstParts(now).year)
  return c.html(html, 200, { 'Cache-Control': NO_CACHE })
}

publicRoutes.get('/american', (c) => categoryPage(c, 'american'))
publicRoutes.get('/vintage', (c) => categoryPage(c, 'vintage'))

// 公開専用の道（新しい PHP が呼ぶ）。workers.dev を直接開いた時のために noindex（PHP は引き継がない）
publicRoutes.get('/public/:slug{[a-z0-9-]+}', async (c) => {
  return detailResponse(c, await renderDetail(c.env, c.req.param('slug'), nowMs()), true)
})

// ── sitemap（PHP が取り次ぐ）──
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10) // UTC の日付（W3C 形式）
const maxOf = (xs: Array<number | null | undefined>) => {
  const v = xs.filter((x): x is number => typeof x === 'number' && Number.isFinite(x))
  return v.length ? Math.max(...v) : null
}

publicRoutes.get('/sitemap.xml', async (c) => {
  const bucket = c.env.IMAGES
  let listing: Awaited<ReturnType<typeof readListing>>
  try {
    listing = await readListing(bucket)
  } catch (e) {
    console.error('listing unreadable (sitemap):', String(e))
    return unavailable(c)
  }
  const [pricing, cats] = await Promise.all([
    readPricing(bucket).catch(() => null),
    readCategories(bucket).catch(() => null),
  ])
  const floor = Date.parse(c.env.REWRITE_RELEASED_AT ?? '')
  const rows = listing.doc.rows.filter(isListed)
  const urls: Array<{ loc: string; last: number | null }> = [
    { loc: SITE.stockBase, last: listing.uploaded },
  ]
  for (const row of rows) {
    const head = await bucket.head(row.htmlKey)
    const priced = pricing?.doc.bySlug[row.slug]?.updatedAt
    const last = maxOf([
      head?.uploaded instanceof Date ? head.uploaded.getTime() : null,
      priced ? Date.parse(priced) : null,
      row.statusChangedAt ? Date.parse(row.statusChangedAt) : null,
    ])
    urls.push({ loc: `${SITE.stockBase}${row.slug}`, last: last === null ? null : maxOf([last, floor]) })
  }
  if (readFlags(c.env).siteLinks) {
    const last = maxOf([listing.uploaded, cats?.uploaded ?? null])
    urls.push({ loc: SITE.american, last }, { loc: SITE.vintage, last })
  }
  const body = urls.map((u) => `  <url><loc>${u.loc}</loc>${u.last ? `<lastmod>${isoDay(u.last)}</lastmod>` : ''}</url>`).join('\n')
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</urlset>\n`
  return c.body(xml, 200, { 'content-type': 'application/xml; charset=utf-8', 'cache-control': 'public, max-age=60' })
})

// ── 画像・音声・公開の一覧データ ──
const MIME: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml',
  heic: 'image/heic', heif: 'image/heif', avif: 'image/avif', mp3: 'audio/mpeg', mp4: 'video/mp4', json: 'application/json',
}

publicRoutes.get('/api/image/:key{.+}', async (c) => {
  const key = c.req.param('key')
  if (key === 'lp/index.json') {
    // 公開の一覧データ: v2 から絞って作る（金額は出さない。旧 PHP は slug と status しか使わない）
    try {
      const rows = (await readListing(c.env.IMAGES)).doc.rows.filter(isListed)
      const out = rows.map((r) => ({
        slug: r.slug, name: r.name, nameJa: r.nameJa, year: r.year, heroUrl: r.heroUrl, status: r.status,
        price: '詳細ページをご覧ください',
      }))
      return c.json(out, 200, { 'Cache-Control': 'no-cache, no-store, must-revalidate' })
    } catch (e) {
      console.error('listing unreadable (public json):', String(e))
      return unavailable(c)
    }
  }
  if (!isPublicObjectKey(key)) return c.notFound()
  if (key.startsWith('audio/')) {
    // 公開中・売約の行の audioKey が今指している音声だけ（古い音声・金額入りの音声は 404）
    try {
      const rows = (await readListing(c.env.IMAGES)).doc.rows
      if (!rows.some((r) => isListed(r) && r.audioKey === key)) return c.notFound()
    } catch (e) {
      console.error('listing unreadable (audio):', String(e))
      return unavailable(c)
    }
  }
  const obj = await c.env.IMAGES.get(key)
  if (!obj) return c.notFound()
  const headers = new Headers()
  obj.writeHttpMetadata(headers)
  headers.set('x-content-type-options', 'nosniff')
  if (!headers.has('content-type')) headers.set('content-type', MIME[key.split('.').pop()?.toLowerCase() ?? ''] ?? 'image/jpeg')
  // 音声は差し替わるので覚えさせない（古い音声を出し続けない）。画像は名前ごとに変わらないので長く
  headers.set('cache-control', key.startsWith('audio/') ? 'no-cache, must-revalidate' : 'public, max-age=31536000')
  return new Response(obj.body, { headers })
})

// 旧 /{slug}（必ず最後に登録する）
publicRoutes.get('/:slug{[a-z0-9-]+}', async (c) => {
  return detailResponse(c, await renderLegacy(c.env, c.req.param('slug'), nowMs()), false)
})

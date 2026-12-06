import { isListed, readListing, type ListingRow } from './listing'
import { effectivePrice, readPricing, type PricingDoc } from './pricing'
import { readCategories, type CategoriesDoc } from './categories'
import { readFlags, type Flags } from './flags'
import { rewriteLp } from './lp-rewrite'
import { readSlugMoves, JsonUnreadableError } from './r2-json'
import { jstParts } from './jst'
import { SITE } from './site'
import type { Env } from './env'

// ── 在庫の詳細を返す（/public/{slug} と旧 /{slug} が同じ中身を返す）──

export type DetailResult =
  | { kind: 'ok'; html: string; row: ListingRow }
  | { kind: 'not-found' }
  | { kind: 'unavailable' }
  | { kind: 'redirect'; location: string }

export const UNAVAILABLE_TEXT = 'ただいまこのページを表示できません。少し時間をおいてもう一度お試しください。'

// 価格・分類は読めなくても配信は止めない（価格は出さない＝安全側、分類の案内は在庫一覧へ）
async function readPricingSafe(bucket: R2Bucket): Promise<PricingDoc | null> {
  try {
    return (await readPricing(bucket)).doc
  } catch (e) {
    console.error('pricing unreadable; prices hidden:', String(e))
    return null
  }
}

async function readCategoriesSafe(bucket: R2Bucket): Promise<CategoriesDoc | null> {
  try {
    return (await readCategories(bucket)).doc
  } catch (e) {
    console.error('categories unreadable:', String(e))
    return null
  }
}

export function categoryUrlFor(cats: CategoriesDoc | null, slug: string): string | null {
  const list = cats?.bySlug[slug] ?? []
  if (list.includes('american')) return SITE.american
  if (list.includes('vintage')) return SITE.vintage
  return null
}

export async function renderDetail(env: Env, slug: string, now: number, flags: Flags = readFlags(env)): Promise<DetailResult> {
  let rows: ListingRow[]
  try {
    rows = (await readListing(env.IMAGES)).doc.rows
  } catch (e) {
    console.error('listing unreadable while serving LP:', String(e))
    return { kind: 'unavailable' }
  }
  const row = rows.find((r) => r.slug === slug)
  if (!row || !isListed(row)) return { kind: 'not-found' }
  const obj = await env.IMAGES.get(row.htmlKey)
  if (!obj) {
    console.error('listed LP has no html:', row.htmlKey)
    return { kind: 'unavailable' }
  }
  const [pricing, cats] = await Promise.all([readPricingSafe(env.IMAGES), readCategoriesSafe(env.IMAGES)])
  const price = effectivePrice(pricing?.bySlug[slug], row, now, flags.monthlyFees)
  const html = rewriteLp(await obj.text(), {
    row, price, flags, categoryUrl: categoryUrlFor(cats, slug), year: jstParts(now).year,
  })
  return { kind: 'ok', html, row }
}

// 旧 /{slug}: 付け替え済みの旧スラッグは新URLへ、一覧に載った車は SITE_LINKS=on なら正規URLへ301
export async function renderLegacy(env: Env, slug: string, now: number): Promise<DetailResult> {
  try {
    const moves = await readSlugMoves(env.IMAGES)
    const mv = moves[slug]
    if (mv?.state === 'moved') return { kind: 'redirect', location: `${SITE.stockBase}${mv.to}` }
  } catch (e) {
    if (!(e instanceof JsonUnreadableError)) throw e
    console.error('slug-moves unreadable:', String(e))
  }
  const flags = readFlags(env)
  const res = await renderDetail(env, slug, now, flags)
  if (res.kind === 'ok' && flags.siteLinks) return { kind: 'redirect', location: `${SITE.stockBase}${slug}` }
  return res
}

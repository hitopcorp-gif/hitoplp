/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { FakeR2Bucket, ALLOWED_UID, PROJECT_ID } from './helpers'
import { LISTING_KEY, type ListingRow, type PublishedSpec } from '../listing'
import { PRICING_KEY, type PricingEntry } from '../pricing'

// 試験用の在庫データ（本番の既存ページ3件を読むだけで取得したもの: 公開中ウィッシュ・売約タンドラ・ASK の XM）

export const ADMIN_KEY = 'test-admin-key-xyz'
export const WISH = 'toyota-wish-18s-mvj3htkw'
export const TUNDRA = 'toyota-tundra-double-cab-sr5-57-v8-4wd-mvhfudur'
export const XM = 'bmw-xm-mol3014g'

export const fixture = (slug: string) => readFileSync(join(__dirname, 'fixtures', `${slug}.html`), 'utf8')

export function makeEnv(bucket: FakeR2Bucket, overrides: Record<string, string> = {}) {
  return {
    ANTHROPIC_API_KEY: 'unused',
    ELEVENLABS_API_KEY: '',
    ELEVENLABS_VOICE_ID: '',
    FAL_KEY: '',
    ADMIN_API_KEY: ADMIN_KEY,
    ALLOWED_ORIGIN: '*',
    FIREBASE_PROJECT_ID: PROJECT_ID,
    ALLOWED_UIDS: `${ALLOWED_UID},staff-uid-2`,
    OWNER_UIDS: ALLOWED_UID,
    SITE_LINKS: 'off',
    ADMIN_WRITES: 'on',
    SERVE_MODE: 'full',
    VINTAGE_MAX_YEAR: '1989',
    REWRITE_RELEASED_AT: '2026-12-01T00:00:00Z',
    IMAGES: bucket.asR2(),
    ...overrides,
  }
}

export const spec = (over: Partial<PublishedSpec> = {}): PublishedSpec => ({
  name: 'Toyota Wish 1.8S', year: 2009, mileage: '6.5万km', shaken: '2027年3月', hasRepairHistory: false, transmission: 'AT', ...over,
})

export function row(slug: string, over: Partial<ListingRow> = {}): ListingRow {
  return {
    slug, vehicleId: `veh-${slug.slice(0, 12)}`, status: 'published', listingVersion: 1,
    htmlKey: `lp/${slug}/1-abcd1234.html`, name: 'Toyota Wish 1.8S', nameJa: 'トヨタ ウィッシュ 1.8S', year: 2009,
    heroUrl: 'https://hitoplp-api.hitopcorp.workers.dev/api/image/v-1792646333112-twyuusuh27e.webp',
    publishedSpec: spec(), statusChangedAt: '2026-11-01T00:00:00.000Z', ...over,
  }
}

export function pricing(vehicleId: string, over: Partial<PricingEntry> = {}): PricingEntry {
  return {
    vehicleId,
    totalPriceYen: 599000,
    bodyPriceYen: 499000,
    registrationTiming: 'current',
    registrationRegion: '福岡県内',
    deliveryTerms: '店頭納車',
    isAsk: false,
    adItems: {
      firstRegistration: '2009-04', inspection: 'with', warranty: { has: false, period: '', distance: '' },
      recycle: 'deposited', color: 'ブラック', chassisLast3: '123', meter: { exchanged: false, before: '', after: '' },
    },
    pricedSpec: { year: 2009, hasRepairHistory: false },
    version: 1,
    updatedAt: '2026-11-10T00:00:00.000Z',
    ...over,
  }
}

// 一覧・本文・価格を置く
export async function seed(bucket: FakeR2Bucket, rows: ListingRow[], prices: Record<string, PricingEntry> = {}) {
  for (const r of rows) {
    const src = r.slug === TUNDRA || r.slug === XM || r.slug === WISH ? fixture(r.slug) : fixture(WISH)
    await bucket.put(r.htmlKey, src, { httpMetadata: { contentType: 'text/html; charset=utf-8' } })
  }
  await bucket.put(LISTING_KEY, JSON.stringify({ version: 1, rows }), { httpMetadata: { contentType: 'application/json' } })
  if (Object.keys(prices).length) {
    await bucket.put(PRICING_KEY, JSON.stringify({ version: 1, bySlug: prices }), { httpMetadata: { contentType: 'application/json' } })
  }
}

export const listingOf = async (bucket: FakeR2Bucket) =>
  JSON.parse(await bucket.objects.get(LISTING_KEY)!.text()) as { rows: ListingRow[]; purged?: string[] }

// HTML の中の金額（¥・円・万円）を数える
export const moneyIn = (html: string) => html.match(/[¥￥]\s?[0-9][0-9,]*|[0-9][0-9,.]*\s?万?円/g) ?? []

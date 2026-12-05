import { casUpdate, ConflictError } from './r2-json'
import { emptyListing, LISTING_KEY, parseListing, type ListingRow } from './listing'
import { removePricing } from './pricing'
import { removeCategories } from './categories'

// ── 完全な削除（社長だけ。片付けた車だけ）──
// 順番: ①一覧の行をこの車の「片付けた」行で押さえる → ②本文・音声・価格・分類を消す → ③最後に行を外す。
// 消している間も行が残るので、同じURLで別の車が公開しようとしても「別の車が使っています」で断られる。

const NOT_ARCHIVED = '完全な削除は、片付けた車だけにできます。'

// ① 行が無ければ本文の無い「片付けた」行を書く。この車の片付けた行ならそのまま。別の車の行なら 'other'
async function holdForPurge(bucket: R2Bucket, slug: string, vehicleId: string, nowIso: string): Promise<'mine' | 'other'> {
  return casUpdate(bucket, {
    key: LISTING_KEY,
    parse: parseListing,
    empty: emptyListing,
    guardSlug: slug,
    mustExist: true,
    mutate: (doc) => {
      const row = doc.rows.find((r) => r.slug === slug)
      if (row && row.vehicleId !== vehicleId) return { doc, result: 'other' as const, write: false }
      if (row && row.status !== 'archived') throw new ConflictError(NOT_ARCHIVED)
      if (row) return { doc, result: 'mine' as const, write: false }
      const hold: ListingRow = {
        slug, vehicleId, status: 'archived', listingVersion: 1, htmlKey: '', name: '', nameJa: '', year: 0, heroUrl: '',
        statusChangedAt: nowIso, updatedAt: nowIso,
      }
      return { doc: { ...doc, rows: [hold, ...doc.rows] }, result: 'mine' as const }
    },
  })
}

// ③ この車の片付けた行だけを外す
async function removeArchivedRow(bucket: R2Bucket, slug: string, vehicleId: string): Promise<void> {
  await casUpdate(bucket, {
    key: LISTING_KEY,
    parse: parseListing,
    empty: emptyListing,
    guardSlug: slug,
    mutate: (doc) => {
      const row = doc.rows.find((r) => r.slug === slug)
      if (!row || row.vehicleId !== vehicleId) return { doc, result: null, write: false }
      if (row.status !== 'archived') throw new ConflictError(NOT_ARCHIVED)
      return { doc: { ...doc, rows: doc.rows.filter((r) => r.slug !== slug) }, result: null }
    },
  })
}

async function removePrefix(bucket: R2Bucket, prefix: string) {
  let cursor: string | undefined
  do {
    const page = await bucket.list({ prefix, cursor })
    if (page.objects.length) await bucket.delete(page.objects.map((o) => o.key))
    cursor = page.truncated ? page.cursor : undefined
  } while (cursor)
}

// 同じURLの行が別の車のものなら、URLの下の本文・音声には触らず、この車の価格・分類だけを消す（filesKept: true）
export async function purgeVehicle(bucket: R2Bucket, slug: string, vehicleId: string, nowIso: string): Promise<{ filesKept: boolean }> {
  const held = await holdForPurge(bucket, slug, vehicleId, nowIso)
  await removePricing(bucket, slug, vehicleId)
  await removeCategories(bucket, slug, vehicleId)
  if (held === 'other') return { filesKept: true }
  await removePrefix(bucket, `lp/${slug}/`)
  await removePrefix(bucket, `audio/${slug}/`)
  await bucket.delete([`lp/${slug}.html`, `audio/${slug}.mp3`, `audio/${slug}-reel.mp3`])
  await removeArchivedRow(bucket, slug, vehicleId)
  return { filesKept: false }
}

import { casUpdate, ConflictError, readJson } from './r2-json'
import { emptyListing, LISTING_KEY, parseListing, PURGED_MAX, PURGING_MESSAGE, type ListingRow } from './listing'
import { isoFromMs } from './jst'
import { removePricing } from './pricing'
import { removeCategories } from './categories'

// ── 完全な削除（社長だけ。片付けた車だけ）──
// 順番: ①一覧の行に「削除の途中」の印を付けて押さえる → ②本文・音声・価格・分類を消す → ③最後に行を外す。
// 消している間も行が残るので、同じURLで別の車が公開しようとしても「別の車が使っています」で断られる。

const NOT_ARCHIVED = '完全な削除は、片付けた車だけにできます。'
const TAKEN_OVER = '別の完全な削除が先に進んだので、この削除は止めました。画面を読み直してください。'

// 途中で止まった削除（印が付いたまま）は、この時間を過ぎたら社長がやり直せる
const STALE_PURGE_MS = 10 * 60 * 1000

// ① 行に「削除の途中」の印を付けて押さえる（行が無ければ印つきの片付けた行を書く）。
//    印がある間は、戻す・公開・別の完全な削除が断られる。別の車の行なら 'other'（何も書かない）
async function holdForPurge(bucket: R2Bucket, slug: string, vehicleId: string, token: string, nowMs: number): Promise<'mine' | 'other'> {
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
      if (row?.purging) {
        const started = Date.parse(row.purging.split(' ')[0])
        if (!Number.isNaN(started) && nowMs - started < STALE_PURGE_MS) throw new ConflictError(PURGING_MESSAGE)
      }
      const iso = token.split(' ')[0]
      const held: ListingRow = row
        ? { ...row, purging: token }
        : { slug, vehicleId, status: 'archived', listingVersion: 1, htmlKey: '', name: '', nameJa: '', year: 0, heroUrl: '', statusChangedAt: iso, updatedAt: iso, purging: token }
      const rows = row ? doc.rows.map((r) => (r.slug === slug ? held : r)) : [held, ...doc.rows]
      return { doc: { ...doc, rows }, result: 'mine' as const }
    },
  })
}

// ③ 自分が付けた印の行だけを外す（印が違えば、別の削除がやり直したので触らない）
async function removeHeldRow(bucket: R2Bucket, slug: string, vehicleId: string, token: string): Promise<void> {
  await casUpdate(bucket, {
    key: LISTING_KEY,
    parse: parseListing,
    empty: emptyListing,
    guardSlug: slug,
    mutate: (doc) => {
      const row = doc.rows.find((r) => r.slug === slug)
      if (!row || row.purging !== token) return { doc, result: null, write: false }
      // 車両IDを「完全に削除した車」に記録する（遅れて届いた公開・戻すを断る）
      const purged = [vehicleId, ...(doc.purged ?? []).filter((v) => v !== vehicleId)].slice(0, PURGED_MAX)
      return { doc: { ...doc, rows: doc.rows.filter((r) => r.slug !== slug), purged }, result: null }
    },
  })
}

// 行を持たない車を「完全に削除した車」に記録する
async function recordPurged(bucket: R2Bucket, vehicleId: string): Promise<void> {
  await casUpdate(bucket, {
    key: LISTING_KEY,
    parse: parseListing,
    empty: emptyListing,
    mutate: (doc) => {
      // この車の行が別のURLに残っているなら記録しない（そちらの公開を止めない）
      if (doc.rows.some((r) => r.vehicleId === vehicleId)) return { doc, result: null, write: false }
      const purged = [vehicleId, ...(doc.purged ?? []).filter((v) => v !== vehicleId)].slice(0, PURGED_MAX)
      return { doc: { ...doc, purged }, result: null }
    },
  })
}

// 一覧の行に、まだ自分の印が付いているか（読むだけ）
async function stillHeld(bucket: R2Bucket, slug: string, token: string): Promise<boolean> {
  const doc = await readJson(bucket, LISTING_KEY, parseListing, emptyListing)
  return doc.doc.rows.some((r) => r.slug === slug && r.purging === token)
}

// 一覧を取った「後」に印がまだ自分のものかを確かめてから消す。印がある間は同じURLで別の車は公開できないので、
// 確かめた時点で取った一覧は全部この車の古いファイル（後から遅れて消しても、別の車の新しい本文は入っていない）
async function removePrefix(bucket: R2Bucket, slug: string, prefix: string, token: string) {
  let cursor: string | undefined
  do {
    const page = await bucket.list({ prefix, cursor })
    if (!(await stillHeld(bucket, slug, token))) throw new ConflictError(TAKEN_OVER)
    if (page.objects.length) await bucket.delete(page.objects.map((o) => o.key))
    cursor = page.truncated ? page.cursor : undefined
  } while (cursor)
}

// 同じURLの行が別の車のものなら、URLの下の本文・音声には触らず、この車の価格・分類だけを消す（filesKept: true）
export async function purgeVehicle(bucket: R2Bucket, slug: string, vehicleId: string, nowMs: number): Promise<{ filesKept: boolean }> {
  const token = `${isoFromMs(nowMs)} ${crypto.randomUUID()}`
  const held = await holdForPurge(bucket, slug, vehicleId, token, nowMs)
  await removePricing(bucket, slug, vehicleId)
  await removeCategories(bucket, slug, vehicleId)
  if (held === 'other') {
    // URLは別の車が使っているが、この車は完全に削除したので記録する（遅れて届いたこの車の公開・戻すを断る）
    await recordPurged(bucket, vehicleId)
    return { filesKept: true }
  }
  await removePrefix(bucket, slug, `lp/${slug}/`, token)
  await removePrefix(bucket, slug, `audio/${slug}/`, token)
  // 旧い名前（lp/{slug}.html 等）は、新しい公開では書けない（upload-policy）ので、別の車の物にはならない
  if (!(await stillHeld(bucket, slug, token))) throw new ConflictError(TAKEN_OVER)
  await bucket.delete([`lp/${slug}.html`, `audio/${slug}.mp3`, `audio/${slug}-reel.mp3`])
  await removeHeldRow(bucket, slug, vehicleId, token)
  return { filesKept: false }
}

import { SLUG_PATTERN } from './upload-policy'
import { casUpdate, ConflictError, JsonUnreadableError, readJson, type ReadResult } from './r2-json'

// ── 在庫の一覧 lp/v2/index.json（状態の正）──
// 旧 Worker は lp/index.json と lp/{slug}.html にしか書かないので、新しい置き場は書き戻されない。
// 各行は車両（vehicleId）に1対1。公開・売約・非公開・片付けは「読んだ版」（listingVersion）を付けて送り、
// 今の版と違えば 409。本文は行の htmlKey のファイルだけを配信する。

export const LISTING_KEY = 'lp/v2/index.json'

export type ListingStatus = 'published' | 'sold' | 'draft' | 'archived'

// 本文の仕様欄を作ったのと同じ値（価格の横の共通項目はここから出す）
export type PublishedSpec = {
  name: string
  year: number
  mileage: string
  shaken: string
  hasRepairHistory: boolean
  transmission?: string
  drive?: string
  engine?: string
}

export type ListingRow = {
  slug: string
  vehicleId: string
  status: ListingStatus
  listingVersion: number
  htmlKey: string
  name: string
  nameJa: string
  year: number
  heroUrl: string
  audioKey?: string
  publishedSpec?: PublishedSpec
  statusChangedAt?: string
  purging?: string // 完全な削除の途中の印（"{開始時刻ISO} {乱数}"。purge.ts だけが付け外しする）
  updatedAt?: string
}

// purged: 完全に削除した車の車両ID（遅れて届いた公開・戻すを断るため。新しい順に最大 PURGED_MAX 件）
export type ListingDoc = { version: 1; rows: ListingRow[]; migrationEpoch?: number; purged?: string[] }
export const PURGED_MAX = 2000

export const isListed = (r: ListingRow) => r.status === 'published' || r.status === 'sold'

export const htmlKeyPattern = (slug: string) =>
  new RegExp(`^lp/${slug.replace(/[^a-z0-9-]/g, '')}/(\\d{1,9})-[a-z0-9]{4,32}\\.html$`)
const AUDIO_KEY = /^audio\/[a-z0-9-]{1,200}(?:\.mp3|\/[A-Za-z0-9-]{1,80}\.mp3)$/

const isText = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max
const isYear = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1900 && v <= 2100

export function parseSpec(v: unknown): PublishedSpec | string {
  if (!v || typeof v !== 'object') return 'publishedSpec must be an object'
  const s = v as Record<string, unknown>
  if (!isText(s.name, 300) || s.name.trim() === '') return 'publishedSpec.name required'
  if (!isYear(s.year)) return 'publishedSpec.year must be an integer year'
  if (!isText(s.mileage, 100) || !isText(s.shaken, 100)) return 'publishedSpec.mileage/shaken must be strings'
  if (typeof s.hasRepairHistory !== 'boolean') return 'publishedSpec.hasRepairHistory must be boolean'
  for (const k of ['transmission', 'drive', 'engine'] as const) {
    if (s[k] !== undefined && !isText(s[k], 200)) return `publishedSpec.${k} must be a string`
  }
  const opt = (k: 'transmission' | 'drive' | 'engine') => (typeof s[k] === 'string' ? { [k]: s[k] as string } : {})
  return {
    name: s.name, year: s.year, mileage: s.mileage, shaken: s.shaken, hasRepairHistory: s.hasRepairHistory,
    ...opt('transmission'), ...opt('drive'), ...opt('engine'),
  }
}

function parseRow(v: unknown): ListingRow {
  const r = v as Record<string, unknown>
  if (!r || typeof r !== 'object') throw new Error('row must be an object')
  if (typeof r.slug !== 'string' || !SLUG_PATTERN.test(r.slug)) throw new Error('row.slug')
  if (!isText(r.vehicleId, 128) || r.vehicleId === '') throw new Error(`row.vehicleId (${r.slug})`)
  if (!['published', 'sold', 'draft', 'archived'].includes(r.status as string)) throw new Error(`row.status (${r.slug})`)
  if (typeof r.listingVersion !== 'number' || !Number.isInteger(r.listingVersion) || r.listingVersion < 1) {
    throw new Error(`row.listingVersion (${r.slug})`)
  }
  // 本文の無い行は「一度も公開せずに片付けた車」の印（古い画面からの初回公開を版の照合で断るため）と、それを社長が戻したもの
  const tombstone = (r.status === 'archived' || r.status === 'draft') && r.htmlKey === ''
  if (typeof r.htmlKey !== 'string' || (!tombstone && !htmlKeyPattern(r.slug).test(r.htmlKey))) throw new Error(`row.htmlKey (${r.slug})`)
  if (r.audioKey !== undefined && (typeof r.audioKey !== 'string' || !AUDIO_KEY.test(r.audioKey))) {
    throw new Error(`row.audioKey (${r.slug})`)
  }
  let publishedSpec: PublishedSpec | undefined
  if (r.publishedSpec !== undefined) {
    const s = parseSpec(r.publishedSpec)
    if (typeof s === 'string') throw new Error(`${s} (${r.slug})`)
    publishedSpec = s
  }
  return {
    slug: r.slug,
    vehicleId: r.vehicleId,
    status: r.status as ListingStatus,
    listingVersion: r.listingVersion,
    htmlKey: r.htmlKey,
    name: isText(r.name, 300) ? r.name : '',
    nameJa: isText(r.nameJa, 300) ? r.nameJa : '',
    year: isYear(r.year) ? r.year : 0,
    heroUrl: isText(r.heroUrl, 2000) && r.heroUrl.startsWith('https://') ? r.heroUrl : '',
    ...(typeof r.audioKey === 'string' ? { audioKey: r.audioKey } : {}),
    ...(publishedSpec ? { publishedSpec } : {}),
    ...(typeof r.statusChangedAt === 'string' ? { statusChangedAt: r.statusChangedAt } : {}),
    ...(typeof r.purging === 'string' && r.purging.length <= 100 ? { purging: r.purging } : {}),
    ...(typeof r.updatedAt === 'string' ? { updatedAt: r.updatedAt } : {}),
  }
}

export function parseListing(raw: unknown): ListingDoc {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('not an object')
  const d = raw as { version?: unknown; rows?: unknown; migrationEpoch?: unknown; purged?: unknown }
  if (d.version !== 1 || !Array.isArray(d.rows)) throw new Error('version/rows')
  const rows = d.rows.map(parseRow)
  const seen = new Set<string>()
  for (const r of rows) {
    if (seen.has(r.slug)) throw new Error(`duplicate slug ${r.slug}`)
    seen.add(r.slug)
  }
  const purged = Array.isArray(d.purged) ? d.purged.filter((v): v is string => typeof v === 'string' && v.length <= 128).slice(0, PURGED_MAX) : []
  return {
    version: 1, rows,
    ...(typeof d.migrationEpoch === 'number' ? { migrationEpoch: d.migrationEpoch } : {}),
    ...(purged.length ? { purged } : {}),
  }
}

export const emptyListing = (): ListingDoc => ({ version: 1, rows: [] })

// 配信・読み取り用。一覧が無い時も「読めない」扱い（移行前に下書きと取り違えて 404 を返さない）
export async function readListing(bucket: R2Bucket): Promise<ReadResult<ListingDoc>> {
  const res = await readJson(bucket, LISTING_KEY, parseListing, emptyListing)
  if (!res.obj) throw new JsonUnreadableError(`${LISTING_KEY} がありません`)
  return res
}

export const OTHER_VEHICLE_MESSAGE = 'このURLは別の車が使っています。'
export const ARCHIVED_MESSAGE = 'この車は片付け済みです。社長の画面で「戻す」を押してから操作してください。'
export const PURGED_MESSAGE = 'この車は完全に削除されています。画面を読み直してください。'
export const PURGING_MESSAGE = 'この車は完全な削除の途中です。少し待ってから画面を読み直してください。'
export const STALE_MESSAGE = '他の画面で公開状態が変わりました。読み直してください。'

export type ListingChange = {
  slug: string
  vehicleId: string
  expectedVersion: number // 行が無い時は 0
  status: ListingStatus
  htmlKey?: string // 公開・売約では必須
  entry?: { name: string; nameJa: string; year: number; heroUrl: string }
  publishedSpec?: PublishedSpec
  audioKey?: string
  onlyIfPublished?: boolean // 公開中のまま書き出し直す時（?republish=1）。公開中でなければ断る
}

export type ListingChangeResult = { row: ListingRow; previous: ListingRow | null; noop?: boolean }

// 音声の鍵 audio/{slug}/{YYYYMMDDHHMMSS}-{乱数}.mp3 の時刻で新しい方を選ぶ（古い画面が送った旧い音声で上書きしない）
function newerAudio(prev: string | undefined, next: string | undefined): string | undefined {
  if (!next) return prev
  if (!prev) return next
  const stamp = (k: string) => /\/(\d{14})-[^/]*\.mp3$/.exec(k)?.[1] ?? ''
  return stamp(next) > stamp(prev) ? next : prev
}

// 状態の更新を1回の書き込みにする（読んだ版の照合 → 版を1増やす）。nowIso は呼び出し側が渡す
export function applyListingChange(doc: ListingDoc, ch: ListingChange, nowIso: string): { doc: ListingDoc; result: ListingChangeResult } {
  const previous = doc.rows.find((r) => r.slug === ch.slug) ?? null
  // 完全に削除した車は、遅れて届いた公開・片付けも受け付けない
  if (doc.purged?.includes(ch.vehicleId)) throw new ConflictError(PURGED_MESSAGE)
  // 一度も公開していない車を下書きへ戻すのは、公開先に何も無いので書かずに通す。
  // 片付けは、行が無ければ本文の無い「片付けた」行を書く（古い画面が版 0 で初回公開するのを 409 で断る）。
  // 同じURLの行が別の車のものなら書けないので通すだけ（その車の公開は「別の車が使っています」で断られる）。
  // どれも読んだ版が 0 の時だけ（その間に別の画面で公開された車は、版が進んでいるので下の照合で 409）
  const unlisting = ch.status === 'draft' || ch.status === 'archived'
  const otherCar = previous !== null && previous.vehicleId !== ch.vehicleId
  if (unlisting && !ch.htmlKey && ch.expectedVersion === 0 && (otherCar || (!previous && ch.status === 'draft'))) {
    const row = { slug: ch.slug, vehicleId: ch.vehicleId, status: ch.status, listingVersion: 0, htmlKey: '', name: '', nameJa: '', year: 0, heroUrl: '' }
    return { doc, result: { row, previous: null, noop: true } }
  }
  if (previous && previous.vehicleId !== ch.vehicleId) throw new ConflictError(OTHER_VEHICLE_MESSAGE)
  const currentVersion = previous?.listingVersion ?? 0
  if (ch.expectedVersion !== currentVersion) throw new ConflictError(STALE_MESSAGE)
  // 完全な削除の途中の車は、何も変えない
  if (previous?.purging) throw new ConflictError(PURGING_MESSAGE)
  if (ch.onlyIfPublished && previous?.status !== 'published') throw new ConflictError(STALE_MESSAGE)
  // 片付けた車は、社長が「戻す」まで公開・売約・下書きにできない（片付けのやり直しだけ通す）
  if (previous?.status === 'archived' && ch.status !== 'archived') throw new ConflictError(ARCHIVED_MESSAGE)

  const listedNext = ch.status === 'published' || ch.status === 'sold'
  // 公開・売約・再公開は毎回新しい本文（lp/{slug}/{送る版+1}-{乱数}.html）を必ず付ける
  if (listedNext && !ch.htmlKey) throw new ConflictError('本文がありません。画面を読み直してから、もう一度お試しください。')
  if (ch.htmlKey) {
    const m = htmlKeyPattern(ch.slug).exec(ch.htmlKey)
    if (!m || Number(m[1]) !== currentVersion + 1) throw new ConflictError(STALE_MESSAGE)
  }
  const htmlKey = ch.htmlKey ?? previous?.htmlKey ?? ''
  if (!htmlKey && !unlisting) throw new ConflictError('この車はまだ公開されていません。')
  const base = previous ?? { name: '', nameJa: '', year: 0, heroUrl: '' }
  const row: ListingRow = {
    slug: ch.slug,
    vehicleId: ch.vehicleId,
    status: ch.status,
    listingVersion: currentVersion + 1,
    htmlKey,
    name: ch.entry?.name ?? base.name,
    nameJa: ch.entry?.nameJa ?? base.nameJa,
    year: ch.entry?.year ?? base.year,
    heroUrl: ch.entry?.heroUrl ?? base.heroUrl,
    ...(newerAudio(previous?.audioKey, ch.audioKey) ? { audioKey: newerAudio(previous?.audioKey, ch.audioKey) } : {}),
    ...((ch.publishedSpec ?? previous?.publishedSpec) ? { publishedSpec: ch.publishedSpec ?? previous?.publishedSpec } : {}),
    statusChangedAt: previous && previous.status === ch.status ? (previous.statusChangedAt ?? nowIso) : nowIso,
    updatedAt: nowIso,
  }
  const rest = doc.rows.filter((r) => r.slug !== ch.slug)
  // 公開・売約になった車は先頭へ（新しい順）。それ以外は元の位置
  const rows = previous && !(listedNext && !isListed(previous))
    ? doc.rows.map((r) => (r.slug === ch.slug ? row : r))
    : [row, ...rest]
  return { doc: { ...doc, rows }, result: { row, previous } }
}

export async function updateListing(
  bucket: R2Bucket,
  ch: ListingChange,
  nowIso: string,
  sleep?: (ms: number) => Promise<void>,
  check?: () => Promise<void>, // 公開・売約の版の確かめ（publish-version.ts）
): Promise<ListingChangeResult> {
  return casUpdate(bucket, {
    key: LISTING_KEY,
    parse: parseListing,
    empty: emptyListing,
    guardSlug: ch.slug,
    mustExist: true,
    sleep,
    check,
    mutate: (doc) => {
      const out = applyListingChange(doc, ch, nowIso)
      return { ...out, write: !out.result.noop }
    },
  })
}

// 音声の差し替え（版は上げない。状態の操作とぶつからない）。行が無い・別の車なら何もしない
export async function setListingAudio(bucket: R2Bucket, slug: string, vehicleId: string | null, audioKey: string, nowIso: string): Promise<boolean> {
  return casUpdate(bucket, {
    key: LISTING_KEY,
    parse: parseListing,
    empty: emptyListing,
    guardSlug: slug,
    mutate: (doc) => {
      const row = doc.rows.find((r) => r.slug === slug)
      if (!row || (vehicleId !== null && row.vehicleId !== vehicleId)) return { doc, result: false, write: false }
      const rows = doc.rows.map((r) => (r.slug === slug ? { ...r, audioKey, updatedAt: nowIso } : r))
      return { doc: { ...doc, rows }, result: true }
    },
  })
}

// 片付けた車を戻す（社長だけ）。一覧の行を下書きにして版を1増やす。行が無い・別の車の行なら何もしない
export async function restoreArchivedRow(bucket: R2Bucket, slug: string, vehicleId: string, nowIso: string): Promise<number> {
  return casUpdate(bucket, {
    key: LISTING_KEY,
    parse: parseListing,
    empty: emptyListing,
    guardSlug: slug,
    mustExist: true,
    mutate: (doc) => {
      const row = doc.rows.find((r) => r.slug === slug)
      if (row?.purging) throw new ConflictError(PURGING_MESSAGE)
      if (doc.purged?.includes(vehicleId)) throw new ConflictError(PURGED_MESSAGE)
      if (!row || row.vehicleId !== vehicleId || row.status !== 'archived') return { doc, result: row?.vehicleId === vehicleId ? row.listingVersion : 0, write: false }
      const next = { ...row, status: 'draft' as const, listingVersion: row.listingVersion + 1, statusChangedAt: nowIso, updatedAt: nowIso }
      return { doc: { ...doc, rows: doc.rows.map((r) => (r.slug === slug ? next : r)) }, result: next.listingVersion }
    },
  })
}

// ── R2 の JSON（一覧 lp/v2/index.json・価格 lp/pricing.json・分類 lp/categories.json）を
//    読み直してから書く共通の関数 ──
// 読んだ版（etag）のままの時だけ書く。初回は「まだ無ければ作る」。書けなければ待って読み直す。
// 壊れて読めない時は書かずに止める（空で上書きしない）。
// スラッグの付け替え（設計書 §6-8 ⓪b）: 対象ファイルを読んだ「後で」lp/slug-moves.json を読み、
// 移行中・移行済みの旧スラッグへの更新は書かずに 409 で断る。

export const SLUG_MOVES_KEY = 'lp/slug-moves.json'
const MAX_ATTEMPTS = 8
// R2 は同じキーへの書き込みを毎秒1回程度に制限する（https://developers.cloudflare.com/r2/platform/limits/）
const BACKOFF_BASE_MS = 250
const BACKOFF_MAX_MS = 2000

export const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export class JsonUnreadableError extends Error {}
// 利用者に「読み直してください」と返す断り（409）
export class ConflictError extends Error {}
// やり直しが尽きた（混み合い。409 で返す）
export class BusyError extends Error {}

export type ReadResult<T> = { obj: R2Object | null; doc: T; uploaded: number | null }

// 読む。無ければ empty()、壊れていれば JsonUnreadableError
export async function readJson<T>(
  bucket: R2Bucket,
  key: string,
  parse: (raw: unknown) => T,
  empty: () => T,
): Promise<ReadResult<T>> {
  const obj = await bucket.get(key)
  if (!obj) return { obj: null, doc: empty(), uploaded: null }
  const text = await obj.text() // 読み取りの失敗は「壊れている」と分けて、そのまま投げる
  try {
    const doc = parse(JSON.parse(text))
    const uploaded = obj.uploaded instanceof Date ? obj.uploaded.getTime() : null
    return { obj, doc, uploaded }
  } catch (e) {
    throw new JsonUnreadableError(`${key} を読めません（上書きしません）: ${String(e)}`)
  }
}

export type SlugMoves = Record<string, { to: string; state: 'moving' | 'moved' }>

export function parseSlugMoves(raw: unknown): SlugMoves {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('not an object')
  const out: SlugMoves = {}
  for (const [from, v] of Object.entries(raw as Record<string, unknown>)) {
    if (from === 'migrationEpoch') continue
    const m = v as { to?: unknown; state?: unknown }
    if (typeof m?.to !== 'string' || (m.state !== 'moving' && m.state !== 'moved')) throw new Error(`bad move: ${from}`)
    out[from] = { to: m.to, state: m.state }
  }
  return out
}

export async function readSlugMoves(bucket: R2Bucket): Promise<SlugMoves> {
  return (await readJson(bucket, SLUG_MOVES_KEY, parseSlugMoves, () => ({}))).doc
}

export const MOVED_MESSAGE = 'この車のURLは新しくなりました（移行中）。画面を読み直してください。'

type CasOptions<T, R> = {
  key: string
  parse: (raw: unknown) => T
  empty: () => T
  // 書き換え。結果を返す（書かない時は write:false）。ConflictError を投げれば 409 で止まる
  mutate: (doc: T) => { doc: T; result: R; write?: boolean }
  // このスラッグが移行中・移行済みなら断る（一覧・価格・分類の更新で渡す）
  guardSlug?: string
  // ファイルが無い時は作らずに断る（一覧は移行で置く。無いまま1台だけの一覧を作らない）
  mustExist?: boolean
  // 読んだ「後で」、書く前に毎回確かめる（やり直しの時も）。ConflictError を投げれば書かずに止まる
  check?: () => Promise<void>
  sleep?: (ms: number) => Promise<void>
}

export async function casUpdate<T, R>(bucket: R2Bucket, opts: CasOptions<T, R>): Promise<R> {
  const sleep = opts.sleep ?? defaultSleep
  const httpMetadata = { contentType: 'application/json' }
  let lastError = ''
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    if (attempt > 0) {
      await sleep(Math.min(BACKOFF_BASE_MS * 2 ** (attempt - 1), BACKOFF_MAX_MS) + Math.random() * 250)
    }
    const { obj, doc } = await readJson(bucket, opts.key, opts.parse, opts.empty)
    // 読んだ「後で」付け替えの表を見る（⓪b の順番）
    if (opts.guardSlug) {
      const moves = await readSlugMoves(bucket)
      if (moves[opts.guardSlug]) throw new ConflictError(MOVED_MESSAGE)
    }
    if (!obj && opts.mustExist) throw new JsonUnreadableError(`${opts.key} がありません`)
    await opts.check?.()
    const { doc: next, result, write = true } = opts.mutate(doc)
    if (!write) return result
    const onlyIf = obj ? { etagMatches: obj.etag } : new Headers({ 'If-None-Match': '*' })
    try {
      const written = await bucket.put(opts.key, JSON.stringify(next), { httpMetadata, onlyIf })
      if (written) return result
      lastError = 'precondition failed'
    } catch (e) {
      // 書き込みの回数制限（429）などは、待ってから読み直してやり直す
      lastError = String(e)
      console.error(`${opts.key} put failed (will retry):`, lastError)
    }
  }
  throw new BusyError(`${opts.key} の更新が混み合っています。少し待ってやり直してください（${lastError}）`)
}

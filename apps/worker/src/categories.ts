import { casUpdate, ConflictError, readJson } from './r2-json'
import type { Category } from './makers'

// ── 分類表 lp/categories.json ──
// 一覧とは別のファイルなので、公開・売約・再公開で一覧の行を置き換えても分類は消えない。
// 自動の振り分けは公開・再公開の時に書く。管理画面で直した車（manualSlugs）は自動で上書きしない。

export const CATEGORIES_KEY = 'lp/categories.json'
const CATS: Category[] = ['american', 'european', 'vintage']

export type CategoriesDoc = {
  version: 1
  bySlug: Record<string, Category[]>
  manualSlugs?: string[]
  owners?: Record<string, string> // slug → vehicleId（別の車の分類を書き換えない）
  migrationEpoch?: number
}

export function parseCategoryList(v: unknown): Category[] | string {
  if (!Array.isArray(v) || v.length > 3) return 'categories must be an array'
  const out: Category[] = []
  for (const c of v) {
    if (!CATS.includes(c as Category)) return `unknown category: ${String(c)}`
    if (!out.includes(c as Category)) out.push(c as Category)
  }
  return out
}

export function parseCategories(raw: unknown): CategoriesDoc {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('not an object')
  const d = raw as Record<string, unknown>
  if (d.version !== 1 || !d.bySlug || typeof d.bySlug !== 'object') throw new Error('version/bySlug')
  const bySlug: Record<string, Category[]> = {}
  for (const [slug, v] of Object.entries(d.bySlug as Record<string, unknown>)) {
    const list = parseCategoryList(v)
    if (typeof list === 'string') throw new Error(`${slug}: ${list}`)
    bySlug[slug] = list
  }
  const manualSlugs = Array.isArray(d.manualSlugs) ? d.manualSlugs.filter((s): s is string => typeof s === 'string') : []
  const owners: Record<string, string> = {}
  if (d.owners && typeof d.owners === 'object') {
    for (const [k, v] of Object.entries(d.owners as Record<string, unknown>)) if (typeof v === 'string') owners[k] = v
  }
  return {
    version: 1, bySlug, manualSlugs, owners,
    ...(typeof d.migrationEpoch === 'number' ? { migrationEpoch: d.migrationEpoch } : {}),
  }
}

export const emptyCategories = (): CategoriesDoc => ({ version: 1, bySlug: {}, manualSlugs: [], owners: {} })

export async function readCategories(bucket: R2Bucket) {
  return readJson(bucket, CATEGORIES_KEY, parseCategories, emptyCategories)
}

type Write = { slug: string; vehicleId: string; categories: Category[]; manual: boolean }

// 自動（manual=false）は、手で直した車には書かない。手で直す（manual=true）は常に書き、以後は自動より優先
export async function writeCategories(bucket: R2Bucket, w: Write, sleep?: (ms: number) => Promise<void>): Promise<Category[]> {
  return casUpdate(bucket, {
    key: CATEGORIES_KEY,
    parse: parseCategories,
    empty: emptyCategories,
    guardSlug: w.slug,
    sleep,
    mutate: (doc) => {
      const owner = doc.owners?.[w.slug]
      if (owner && owner !== w.vehicleId) throw new ConflictError('このURLは別の車が使っています。')
      const manual = new Set(doc.manualSlugs ?? [])
      if (!w.manual && manual.has(w.slug)) return { doc, result: doc.bySlug[w.slug] ?? [], write: false }
      const same = JSON.stringify(doc.bySlug[w.slug] ?? null) === JSON.stringify(w.categories) && owner === w.vehicleId
      if (same && (!w.manual || manual.has(w.slug))) return { doc, result: w.categories, write: false }
      if (w.manual) manual.add(w.slug)
      return {
        doc: {
          ...doc,
          bySlug: { ...doc.bySlug, [w.slug]: w.categories },
          manualSlugs: [...manual],
          owners: { ...(doc.owners ?? {}), [w.slug]: w.vehicleId },
        },
        result: w.categories,
      }
    },
  })
}

// 完全な削除（社長だけ）で、その車の分類を外す
export async function removeCategories(bucket: R2Bucket, slug: string, vehicleId: string): Promise<void> {
  await casUpdate(bucket, {
    key: CATEGORIES_KEY, parse: parseCategories, empty: emptyCategories,
    mutate: (doc) => {
      if (!doc.bySlug[slug] && !doc.owners?.[slug]) return { doc, result: undefined, write: false }
      // 持ち主が分かっていて別の車なら消さない
      if (doc.owners?.[slug] && doc.owners[slug] !== vehicleId) return { doc, result: undefined, write: false }
      const bySlug = { ...doc.bySlug }
      const owners = { ...(doc.owners ?? {}) }
      delete bySlug[slug]
      delete owners[slug]
      return { doc: { ...doc, bySlug, owners, manualSlugs: (doc.manualSlugs ?? []).filter((s) => s !== slug) }, result: undefined }
    },
  })
}

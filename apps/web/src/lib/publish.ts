import { uploadObject } from './api'
import { generateLpHtml } from './lp-generator'
import { updateListing, type ListingStatus, type PublishedSpec } from './stock-api'
import type { CarBasicInfo, CarPhoto, GeneratedContent, Vehicle } from '@/types'

// 公開・売約・非公開・片付けの公開先側（R2 の本文と一覧）。
// 本文は配信中のファイルを上書きせず、毎回 lp/{slug}/{送る版+1}-{乱数}.html に書いてから、
// 読んだ版（一覧 expectedVersion・車両データ expectedEditRev・価格 expectedPricingVersion）を付けて一覧を更新する。
// どれかが違えば Worker が 409 で断り、公開ページは何も変わらない。

function randomPart(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8))
  return Array.from(bytes, (b) => b.toString(36).padStart(2, '0')).join('').slice(0, 12)
}

export const versionedHtmlKey = (slug: string, expectedVersion: number) => `lp/${slug}/${expectedVersion + 1}-${randomPart()}.html`

// 本文の仕様欄を作ったのと同じ値（価格の横の共通項目はここから出る）
export function specOf(b: CarBasicInfo): PublishedSpec {
  return {
    name: b.name,
    year: b.year,
    mileage: b.mileage ?? '',
    shaken: b.shaken ?? '',
    hasRepairHistory: Boolean(b.hasRepairHistory),
    ...(b.transmission ? { transmission: b.transmission } : {}),
    ...(b.drive ? { drive: b.drive } : {}),
    ...(b.engine ? { engine: b.engine } : {}),
  }
}

export const heroUrlOf = (photos: CarPhoto[]) => photos.find((p) => p.tag === 'hero')?.url ?? photos[0]?.url ?? ''

export type ListInput = {
  vehicle: Vehicle // 最新の基本情報・写真・音声を入れたもの
  content: GeneratedContent
  status: 'published' | 'sold'
  expectedVersion: number
  expectedPricingVersion: number | null | undefined // undefined: 価格の版を読めていない（Worker が 409 で断る）
  audioKey?: string
  republish?: boolean
}

export async function listVehicle(input: ListInput, onPhase: (t: string) => void) {
  const { vehicle, content, status, expectedVersion } = input
  onPhase(status === 'sold' ? 'SOLD LP生成中...' : 'LP生成中...')
  const html = generateLpHtml({ ...vehicle, status }, content, false)
  onPhase('アップロード中...')
  const htmlKey = versionedHtmlKey(vehicle.slug, expectedVersion)
  await uploadObject(htmlKey, html, 'text/html; charset=utf-8')
  onPhase('インデックス更新中...')
  return updateListing({
    slug: vehicle.slug,
    vehicleId: vehicle.id,
    expectedVersion,
    expectedEditRev: vehicle.editRev ?? 0, // この本文を作った車両データの版
    expectedPricingVersion: input.expectedPricingVersion,
    status,
    htmlKey,
    entry: { name: vehicle.basicInfo.name, nameJa: content.nameJa ?? '', year: vehicle.basicInfo.year, heroUrl: heroUrlOf(vehicle.photos) },
    publishedSpec: specOf(vehicle.basicInfo),
    ...(input.audioKey ? { audioKey: input.audioKey } : {}),
    ...(input.republish ? { republish: true } : {}),
  })
}

// 下書きへ戻す・片付け。一度も公開していない車（読んだ版が 0）も Worker に送る:
// その間に別の画面で公開されていれば版が進んでいるので 409 になり、販売中のまま管理画面から消えることがない
export async function unlistVehicle(vehicle: Vehicle, status: Extract<ListingStatus, 'draft' | 'archived'>, expectedVersion: number) {
  return updateListing({ slug: vehicle.slug, vehicleId: vehicle.id, expectedVersion, status })
}

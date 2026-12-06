#!/usr/bin/env node
// §6-2 ④b〜④c の移行（社長の確認のあと、切替の日に社長 Mac で1回だけ動かす）。
//   node --experimental-strip-types scripts/migrate-v2.mjs --backup <④の控えのフォルダ> --mapping <対応表.json> [--out <出力先>] [--apply]
// 既定は「下見」: 手元の出力先にファイルを作り、何を書くかと SHA-256 を表にするだけ（R2・Firestore には書かない）。
// --apply の時だけ、wrangler で R2 に書き（lp/{slug}/0-{乱数}.html と lp/v2/index.json）、
// 書いた本文を読み戻して控えと SHA-256 が同じことを確かめ（④c）、Firestore の vehicles を vehiclesV2 に写す。
// 旧 lp/index.json・lp/{slug}.html・vehicles は読むだけで、書き換えない。新しい鍵は作らない
// （Firestore は社長の gcloud のログインで取った一時的なアクセストークンを使う: FIRESTORE_TOKEN か `gcloud auth print-access-token`）。
//
// 控えのフォルダ: lp/index.json と lp/{slug}.html（④で R2 から写したもの）
// 対応表（社長か担当が確かめたもの）: { "<slug>": { "vehicleId": "<vehiclesV2 の文書ID>", "sourceVehicleId": "<在庫管理の車両ID>", "firestoreDocId": "<vehicles の文書ID>" } }
//   vehicleId を省くと firestoreDocId（無ければスラッグ）をそのまま使う。
// 旧い音声（audio/{slug}.mp3）は既定では公開側に付けない。人が聞いて金額を読んでいないと確かめた車だけ
//   --audio-ok <slug>=<聞いたMP3のファイル>,… で渡す（今の原稿に金額が無くても、音声が作り直されていないことがあるため）。
//   R2 から取り直さず、人が聞いたそのファイルを新しい名前に上げる（聞いた後に旧 Worker が作り直しても混ざらない）。
// 一覧は、新しい Worker と同じ読み取り（listing.ts の parseListing）で確かめてから書く。

import { createHash, randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { specFromHtml } from '../apps/worker/src/spec-from-html.ts'
import { narrationHasMoney } from '../apps/worker/src/money.ts'
import { pathToFileURL } from 'node:url'

const BUCKET = 'hitoplp-images'
const PROJECT = process.env.FIREBASE_PROJECT_ID ?? 'hitoplp'
const args = process.argv.slice(2)
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined }
const apply = args.includes('--apply')
const backup = opt('--backup')
const mappingPath = opt('--mapping')
const out = opt('--out') ?? join(process.cwd(), 'migrate-v2-out')
// slug → 人が聞いた MP3 のファイル
const audioOk = new Map((opt('--audio-ok') ?? '').split(',').map((x) => x.trim()).filter(Boolean).map((x) => {
  const i = x.indexOf('=')
  return i > 0 ? [x.slice(0, i), x.slice(i + 1)] : [x, '']
}))
if (!backup || !mappingPath) {
  console.error('使い方: --backup <控えのフォルダ> --mapping <対応表.json> [--out <出力先>] [--apply]')
  process.exit(2)
}

const sha = (buf) => createHash('sha256').update(buf).digest('hex')
const rand = () => randomBytes(6).toString('hex')
const SLUG = /^[a-z0-9-]{1,200}$/ // Worker と同じ（壊れたスラッグ -se-4wd-… も §6-8 の付け替えまでは今の URL で載せる）
const nowIso = new Date(Date.now()).toISOString() // UTC で記録する

const oldIndex = JSON.parse(readFileSync(join(backup, 'lp', 'index.json'), 'utf8'))
const mapping = JSON.parse(readFileSync(mappingPath, 'utf8'))
if (!Array.isArray(oldIndex)) throw new Error('lp/index.json が配列ではありません')

// Firestore の vehicles（音声の原稿の確かめと vehiclesV2 への写しに使う）。下見でも読むだけ
async function firestore(method, path, body) {
  const token = process.env.FIRESTORE_TOKEN ?? execFileSync('gcloud', ['auth', 'print-access-token'], { encoding: 'utf8' }).trim()
  const res = await fetch(`https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents/${path}`, {
    method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}),
  })
  if (!res.ok) throw new Error(`Firestore ${method} ${path}: ${res.status} ${await res.text()}`)
  return res.json()
}

async function readVehicles() {
  const docs = []
  let pageToken = ''
  do {
    const page = await firestore('GET', `vehicles?pageSize=300${pageToken ? `&pageToken=${pageToken}` : ''}`)
    docs.push(...(page.documents ?? []))
    pageToken = page.nextPageToken ?? ''
  } while (pageToken)
  return new Map(docs.map((d) => [d.name.split('/').pop(), d]))
}

// 新しい Worker の一覧の読み取りを、そのまま使う（esbuild で1つのファイルにまとめて読み込む）
const checkDir = join(out, '.check')
mkdirSync(checkDir, { recursive: true })
execFileSync(join(import.meta.dirname, '..', 'node_modules', '.bin', 'esbuild'), [
  join(import.meta.dirname, '..', 'apps', 'worker', 'src', 'listing.ts'), '--bundle', '--format=esm', '--platform=neutral', '--log-level=error',
  `--outfile=${join(checkDir, 'listing.mjs')}`,
])
const { parseListing } = await import(pathToFileURL(join(checkDir, 'listing.mjs')).href)
const workerAccepts = (doc) => { try { parseListing(doc); return '' } catch (err) { return err instanceof Error ? err.message : String(err) } }

const vehicles = args.includes('--no-firestore') ? new Map() : await readVehicles()
const stampNow = nowIso.replace(/[-:TZ.]/g, '').slice(0, 14)
const audioCopies = []
const rows = []
const report = ['| slug | 状態 | vehicleId | 本文 SHA-256 | 仕様欄 | 音声 |', '|---|---|---|---|---|---|']
const files = []
const problems = []

for (const e of oldIndex) {
  const slug = e?.slug
  if (typeof slug !== 'string' || !SLUG.test(slug)) { problems.push(`スラッグの形が違う: ${JSON.stringify(slug)}`); continue }
  if (e.status !== 'published' && e.status !== 'sold') { problems.push(`${slug}: 状態が published/sold ではない（${e.status}）`); continue }
  const m = mapping[slug]
  if (!m) { problems.push(`${slug}: 対応表に無い`); continue }
  const vehicleId = m.vehicleId ?? m.firestoreDocId ?? slug
  const htmlPath = join(backup, 'lp', `${slug}.html`)
  if (!existsSync(htmlPath)) { problems.push(`${slug}: 控えに本文が無い`); continue }
  const html = readFileSync(htmlPath)
  const htmlKey = `lp/${slug}/0-${rand()}.html`
  const spec = specFromHtml(html.toString('utf8'))
  const doc = vehicles.get(m.firestoreDocId ?? slug)
  if (!args.includes('--no-firestore') && !doc) { problems.push(`${slug}: Firestore の vehicles に車両データが無い（${m.firestoreDocId ?? slug}）`); continue }
  const narration = doc?.fields?.generatedContent?.mapValue?.fields?.narrationText?.stringValue ?? ''
  // 旧い音声は、人が聞いて確かめた車（--audio-ok）で、しかも今の原稿にも金額が無い車だけ公開側に付ける
  // 公開側は新しい名前に写した音声を指す（旧い名前 audio/{slug}.mp3 は旧 Worker が書き戻せるので指さない）
  const heard = audioOk.get(slug)
  if (heard !== undefined && (!heard || !existsSync(heard))) { problems.push(`${slug}: --audio-ok に聞いた MP3 のファイルが無い（${heard || '未指定'}）`); continue }
  const audioKey = heard && !(narration && narrationHasMoney(narration)) ? `audio/${slug}/${stampNow}-legacy.mp3` : undefined
  if (audioKey) audioCopies.push({ file: heard, to: audioKey, sha: sha(readFileSync(heard)) })
  let row = {
    slug, vehicleId, status: e.status, listingVersion: 1, htmlKey,
    name: String(e.name ?? ''), nameJa: String(e.nameJa ?? ''), year: Number(e.year) || 0, heroUrl: String(e.heroUrl ?? ''),
    ...(audioKey ? { audioKey } : {}), ...(spec ? { publishedSpec: spec } : {}),
  }
  // 新しい Worker が読めない仕様欄は付けない（再公開まで価格なし）。それでも読めない行は止める
  let specNote = spec ? 'OK' : '読めない（再公開まで価格なし）'
  if (workerAccepts({ version: 1, rows: [row] }) && row.publishedSpec) {
    const { publishedSpec: _drop, ...rest } = row
    row = rest
    specNote = 'Worker の条件に合わない（再公開まで価格なし）'
  }
  const why = workerAccepts({ version: 1, rows: [row] })
  if (why) { problems.push(`${slug}: 新しい Worker が一覧の行を読めない（${why}）`); continue }
  rows.push(row)
  files.push({ key: htmlKey, body: html, sha: sha(html) })
  report.push(`| ${slug} | ${e.status} | ${vehicleId} | ${sha(html).slice(0, 16)}… | ${specNote} | ${audioKey ? `付ける（聞いたファイル ${sha(readFileSync(heard)).slice(0, 12)}…）` : 'なし（人が聞いて確かめたら --audio-ok で付ける）'} |`)
}

const ids = rows.map((r) => r.vehicleId)
if (new Set(ids).size !== ids.length) problems.push('対応表で同じ vehicleId が2つの車に付いている')
// 写した後の文書IDが重ならないか（対応表の vehicleId と、対応表に無い車の文書ID）
{
  const mappedDocs = new Set(Object.entries(mapping).map(([s, m]) => m.firestoreDocId ?? s))
  const targets = [...Object.entries(mapping).map(([s, m]) => m.vehicleId ?? m.firestoreDocId ?? s), ...[...vehicles.keys()].filter((d) => !mappedDocs.has(d))]
  if (new Set(targets).size !== targets.length) problems.push('vehiclesV2 の文書IDが重なる（対応表の vehicleId と、対応表に無い車の文書ID）')
}
console.info(`vehiclesV2 へ写す車両データ: ${vehicles.size} 件（対応表に無い下書きも含む）`)
const listing = { version: 1, rows, migrationEpoch: 1 }
{
  const why = workerAccepts(listing)
  if (why) problems.push(`新しい Worker が一覧を読めない（${why}）`)
}
files.push({ key: 'lp/v2/index.json', body: Buffer.from(JSON.stringify(listing)), sha: '' })

for (const f of files) {
  const p = join(out, f.key)
  mkdirSync(dirname(p), { recursive: true })
  writeFileSync(p, f.body)
}
writeFileSync(join(out, 'report.md'), [...report, '', ...(problems.length ? ['## 止まった理由', ...problems.map((p) => `- ${p}`)] : [])].join('\n'))
console.info(report.join('\n'))
if (problems.length) {
  console.error(`\n直してから動かしてください:\n${problems.map((p) => `- ${p}`).join('\n')}`)
  process.exit(1)
}
if (!apply) {
  console.info(`\n下見だけ（R2・Firestore には書いていません）。出力: ${out}`)
  process.exit(0)
}

// ── ここから本番に書く（--apply）──
const wrangler = (...a) => execFileSync('npx', ['wrangler', 'r2', 'object', ...a, '--remote'], { cwd: join(import.meta.dirname, '..', 'apps', 'worker'), stdio: ['ignore', 'pipe', 'inherit'] })
const putAndCheck = (key, file, type, want) => {
  wrangler('put', `${BUCKET}/${key}`, '--file', file, '--content-type', type)
  const back = join(out, 'readback', key)
  mkdirSync(dirname(back), { recursive: true })
  wrangler('get', `${BUCKET}/${key}`, '--file', back)
  if (sha(readFileSync(back)) !== want) throw new Error(`SHA-256 が手元と違う: ${key}`)
}
// 一覧は最後に書く（一覧が指す本文・音声が、先に全部そろっているように）
// 人が聞いて確かめた MP3 を、そのまま新しい名前に上げる（④c と同じく読み戻して照合）
for (const a of audioCopies) putAndCheck(a.to, a.file, 'audio/mpeg', a.sha)
// ④c: 書いた本文を読み戻して控えと同じか
for (const f of files.filter((x) => x.sha)) putAndCheck(f.key, join(out, f.key), 'text/html; charset=utf-8', f.sha)
wrangler('put', `${BUCKET}/lp/v2/index.json`, '--file', join(out, 'lp/v2/index.json'), '--content-type', 'application/json')
console.info('R2: 本文・音声を書いて SHA-256 を照合し、最後に新しい一覧を書きました')

// vehicles → vehiclesV2。全ての車両データを写す（下書きも。対応表に無い車は文書IDをそのまま使い、sourceVehicleId は付けない）。
// 対応表の車は vehicleId を文書IDにして sourceVehicleId を足す。旧 vehicles は書き換えない
const byDocId = new Map(Object.entries(mapping).map(([slug, m]) => [m.firestoreDocId ?? slug, m]))
let copied = 0
for (const [docId, src] of vehicles) {
  const m = byDocId.get(docId)
  const vehicleId = m?.vehicleId ?? docId
  const fields = { ...src.fields, ...(m?.sourceVehicleId ? { sourceVehicleId: { stringValue: String(m.sourceVehicleId) } } : {}) }
  await firestore('PATCH', `vehiclesV2/${encodeURIComponent(vehicleId)}`, { fields })
  copied++
}
if (copied !== vehicles.size) throw new Error(`vehiclesV2 への写しが ${copied}/${vehicles.size} 件で止まりました`)
console.info(`Firestore: vehicles の ${copied} 件を vehiclesV2 に写しました（${nowIso}）`)

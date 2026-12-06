// ── メーカー表（正式名と国）＋車種の例外 ──
// 構造化データの brand（B4）とカテゴリの自動振り分け（B8）の両方がこの表を使う。
// 表に無い車は brand を出さず、カテゴリにも入れない（通常の在庫一覧にだけ出る）。

export type Origin = 'american' | 'european' | 'japanese'
type Maker = { brand: string; origin: Origin; aliases: string[] }

const MAKERS: Maker[] = [
  // アメリカ
  { brand: 'Chevrolet', origin: 'american', aliases: ['chevrolet', 'chevy', 'シボレー'] },
  { brand: 'Cadillac', origin: 'american', aliases: ['cadillac', 'キャデラック'] },
  { brand: 'GMC', origin: 'american', aliases: ['gmc'] },
  { brand: 'Hummer', origin: 'american', aliases: ['hummer', 'ハマー'] },
  { brand: 'Jeep', origin: 'american', aliases: ['jeep', 'ジープ'] },
  { brand: 'Ford', origin: 'american', aliases: ['ford', 'フォード'] },
  { brand: 'Lincoln', origin: 'american', aliases: ['lincoln', 'リンカーン'] },
  { brand: 'Dodge', origin: 'american', aliases: ['dodge', 'ダッジ'] },
  { brand: 'Chrysler', origin: 'american', aliases: ['chrysler', 'クライスラー'] },
  { brand: 'Ram', origin: 'american', aliases: ['ram'] },
  { brand: 'Buick', origin: 'american', aliases: ['buick', 'ビュイック'] },
  { brand: 'Pontiac', origin: 'american', aliases: ['pontiac', 'ポンティアック'] },
  { brand: 'Plymouth', origin: 'american', aliases: ['plymouth', 'プリムス'] },
  { brand: 'Shelby', origin: 'american', aliases: ['shelby', 'シェルビー'] },
  { brand: 'Tesla', origin: 'american', aliases: ['tesla', 'テスラ'] },
  // ヨーロッパ
  { brand: 'Mercedes-AMG', origin: 'european', aliases: ['mercedes-amg', 'メルセデスamg', 'メルセデス-amg'] },
  { brand: 'Mercedes-Benz', origin: 'european', aliases: ['mercedes-benz', 'mercedes benz', 'mercedes', 'benz', 'メルセデス・ベンツ', 'メルセデスベンツ', 'メルセデス', 'ベンツ'] },
  { brand: 'BMW', origin: 'european', aliases: ['bmw'] },
  { brand: 'MINI', origin: 'european', aliases: ['mini', 'ミニ'] },
  { brand: 'Audi', origin: 'european', aliases: ['audi', 'アウディ'] },
  { brand: 'Porsche', origin: 'european', aliases: ['porsche', 'ポルシェ'] },
  { brand: 'Volkswagen', origin: 'european', aliases: ['volkswagen', 'vw', 'フォルクスワーゲン'] },
  { brand: 'Land Rover', origin: 'european', aliases: ['land rover', 'land-rover', 'landrover', 'range rover', 'range', 'ランドローバー', 'レンジローバー'] },
  { brand: 'Jaguar', origin: 'european', aliases: ['jaguar', 'ジャガー'] },
  { brand: 'Volvo', origin: 'european', aliases: ['volvo', 'ボルボ'] },
  { brand: 'Ferrari', origin: 'european', aliases: ['ferrari', 'フェラーリ'] },
  { brand: 'Lamborghini', origin: 'european', aliases: ['lamborghini', 'ランボルギーニ'] },
  { brand: 'Maserati', origin: 'european', aliases: ['maserati', 'マセラティ'] },
  { brand: 'Alfa Romeo', origin: 'european', aliases: ['alfa romeo', 'アルファロメオ'] },
  { brand: 'Fiat', origin: 'european', aliases: ['fiat', 'フィアット'] },
  { brand: 'Abarth', origin: 'european', aliases: ['abarth', 'アバルト'] },
  { brand: 'Bentley', origin: 'european', aliases: ['bentley', 'ベントレー'] },
  { brand: 'Rolls-Royce', origin: 'european', aliases: ['rolls-royce', 'rolls royce', 'ロールスロイス', 'ロールス・ロイス'] },
  { brand: 'Aston Martin', origin: 'european', aliases: ['aston martin', 'アストンマーティン'] },
  { brand: 'McLaren', origin: 'european', aliases: ['mclaren', 'マクラーレン'] },
  { brand: 'Lotus', origin: 'european', aliases: ['lotus', 'ロータス'] },
  { brand: 'Peugeot', origin: 'european', aliases: ['peugeot', 'プジョー'] },
  { brand: 'Renault', origin: 'european', aliases: ['renault', 'ルノー'] },
  { brand: 'Citroën', origin: 'european', aliases: ['citroen', 'citroën', 'シトロエン'] },
  // 日本（brand は出すがカテゴリには入れない。車種の例外は下の表）
  { brand: 'Toyota', origin: 'japanese', aliases: ['toyota', 'トヨタ'] },
  { brand: 'Lexus', origin: 'japanese', aliases: ['lexus', 'レクサス'] },
  { brand: 'Nissan', origin: 'japanese', aliases: ['nissan', '日産', 'ニッサン'] },
  { brand: 'Honda', origin: 'japanese', aliases: ['honda', 'ホンダ'] },
  { brand: 'Mazda', origin: 'japanese', aliases: ['mazda', 'マツダ'] },
  { brand: 'Subaru', origin: 'japanese', aliases: ['subaru', 'スバル'] },
  { brand: 'Mitsubishi', origin: 'japanese', aliases: ['mitsubishi', '三菱'] },
  { brand: 'Suzuki', origin: 'japanese', aliases: ['suzuki', 'スズキ'] },
  { brand: 'Infiniti', origin: 'japanese', aliases: ['infiniti', 'インフィニティ'] },
  { brand: 'Acura', origin: 'japanese', aliases: ['acura', 'アキュラ'] },
]

// メーカーの国だけで決まらない、確認済みの車種（北米専売・北米生産のトラック等）
const MODEL_ORIGIN: Array<{ brand: string; model: RegExp; origin: Origin }> = [
  { brand: 'Toyota', model: /\b(tundra|sequoia|tacoma)\b|タンドラ|セコイア|タコマ/i, origin: 'american' },
]

const norm = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[.．]/g, ' ').replace(/\s+/g, ' ').trim()

// 車名の先頭（英字名・日本語名のどちらでも）からメーカーを決める。長い別名を先に見る
export function detectMaker(...names: string[]): { brand: string; origin: Origin } | null {
  const sorted = MAKERS.flatMap((m) => m.aliases.map((a) => ({ m, a: norm(a) }))).sort((x, y) => y.a.length - x.a.length)
  for (const raw of names) {
    const n = norm(raw ?? '')
    if (!n) continue
    const hit = sorted.find(({ a }) => n === a || n.startsWith(`${a} `) || (/[^\x00-\x7f]/.test(a) && n.startsWith(a)))
    if (!hit) continue
    const ex = MODEL_ORIGIN.find((e) => e.brand === hit.m.brand && names.some((x) => e.model.test(x ?? '')))
    return { brand: hit.m.brand, origin: ex?.origin ?? hit.m.origin }
  }
  return null
}

export type Category = 'american' | 'european' | 'vintage'

// 自動の振り分け（公開・再公開の時）。年式の基準は社長が決める（wrangler.toml の VINTAGE_MAX_YEAR）
export function autoCategories(name: string, nameJa: string, year: number, vintageMaxYear: number): Category[] {
  const maker = detectMaker(name, nameJa)
  const out: Category[] = []
  if (maker?.origin === 'american') out.push('american')
  if (maker?.origin === 'european') out.push('european')
  if (maker && year > 1900 && year <= vintageMaxYear) out.push('vintage')
  return out
}

// ── 金額の表記を見つける・外す ──
// 音声の原稿・SNS の投稿文・配信する本文から、「¥」「円」「万円」付きの金額を扱う。

// ¥1,234,000 / ￥1,234,000 / 499.9万円 / 1,298,000円 / 42万円 / 1億2000万円 / 百万円 など
const DIGITS = '[0-9０-９][0-9０-９,，.．]*'
const KANJI_NUM = '[〇一二三四五六七八九十百千万億]+'
const N = `(?:${DIGITS}|${KANJI_NUM})`
// 金額でない数（走行距離・台数・回数など）の単位。数字の途中で切れた一致も認めない
const NOT_UNIT =
  '(?![0-9０-９〇一二三四五六七八九十百千万億]|[,，.．][0-9０-９]|\\s?(?:km|ｋｍ|Km|KM|キロ|マイル|mile|台|人|回|本|件|個|部|kg|ｋｇ|cc|ｃｃ|馬力|PS|ps|rpm|時間|年|歳|円|ドル))'
// 「走行3万5000」「走行距離はおよそ3万」のような距離の書き方は金額にしない（間に「価格」「総額」などが入れば金額）。
// 数の途中から当てない（「走行13万」の「3万」を金額にしない）
const NOT_MILEAGE =
  '(?<![0-9０-９,，.．〇一二三四五六七八九十百千万億])(?<!(?:走行|距離|メーター|ODO|走って)(?:(?!価格|総額|本体|値段|お値|支払|特価|プライス)[^。！!？?\\n<>]){0,40})'
// 「¥」「円」の付いた金額（仕様欄の中も含め、どこにあっても外す）
const EXPLICIT = [
  `[¥￥]\\s?${DIGITS}`,
  `${N}\\s?億\\s?(?:${N}\\s?万\\s?)?(?:${N})?\\s?円`,
  `${N}\\s?万\\s?(?:${N})?\\s?円`,
  `${N}\\s?円`,
]
const EXPLICIT_RE = new RegExp(EXPLICIT.join('|'), 'g')
export const MONEY_RE = new RegExp(
  [
    ...EXPLICIT,
    // 円の付かない「468万5000」「468万5千」「468万五千」。単位が続くもの（3万5,000km 等）・「走行」の後は金額にしない
    `${NOT_MILEAGE}${DIGITS}\\s?万\\s?(?:${DIGITS}\\s?千?|${KANJI_NUM})${NOT_UNIT}`,
    // 円の付かない「468万」「49.9万」。走行距離・台数・回数などの単位が続くものは金額にしない
    `${NOT_MILEAGE}${DIGITS}\\s?万${NOT_UNIT}`,
    // 漢数字だけの「四百六十八万五千」「四百六十八万」（「万一」は数字が前に無いので当たらない）
    `${NOT_MILEAGE}[一二三四五六七八九十百千]+万[一二三四五六七八九十百千]*${NOT_UNIT}`,
  ].join('|'),
  'g',
)

export function hasMoney(text: string): boolean {
  MONEY_RE.lastIndex = 0
  const found = MONEY_RE.test(text)
  MONEY_RE.lastIndex = 0
  return found
}

// 読み上げ原稿の金額の確かめ。数字をカタカナで書く原稿もあるので、読みの「〜えん」「〜まんえん」も見る
// 円を省いた読み（「ヨンヒャクロクジュウハチマン」）も、数の読みの後に「マン」「オク」が続けば金額とみなす（音声を公開側に付けないだけなので、広めに取る）
const SPOKEN_MONEY = /(?:まん|マン|せん|セン|ひゃく|ヒャク|おく|オク)\s?(?:えん|エン)|(?:[0-9０-９]|[〇一二三四五六七八九十百千万億])\s?(?:えん|エン)|(?:いち|に|さん|よん|ご|ろく|なな|はち|きゅう|じゅう|ひゃく|びゃく|ぴゃく|せん|ぜん|イチ|ニ|サン|ヨン|ゴ|ロク|ナナ|ハチ|キュウ|ジュウ|ヒャク|ビャク|ピャク|セン|ゼン)(?:まん|マン|おく|オク)/
export function narrationHasMoney(text: string): boolean {
  // 読みの区切り（空白・中黒・読点）を詰めてから見る（「ヨンヒャク マン」も金額）
  const packed = text.replace(/[\s　・、,，]/g, '')
  return hasMoney(text) || hasMoney(packed) || SPOKEN_MONEY.test(packed) || /[¥￥]/.test(text)
}

export const SNS_PRICE_NOTE = '価格は在庫ページをご覧ください'

// SNS の投稿文: 金額を外して案内に置き換える（同じ行に何度出ても案内は1回）
export function stripMoneyForSns(text: string): string {
  let replaced = false
  const out = text.replace(MONEY_RE, () => {
    if (replaced) return ''
    replaced = true
    return SNS_PRICE_NOTE
  })
  return out.replace(/[（(]\s*[)）]/g, '').replace(/[ \t]{2,}/g, ' ')
}

// meta description 等: 金額を含む文（「。」区切り）を落とす
export function dropMoneySentences(text: string): string {
  const parts = text.split(/(?<=。)/)
  return parts.filter((p) => !hasMoney(p)).join('').trim()
}

// 本文: 金額を「価格欄の金額」に置き換える（価格欄は配信時に Worker が作る）
export const BODY_MONEY_NOTE = '価格欄の金額'
export function replaceMoneyInBody(text: string): string {
  return text.replace(MONEY_RE, BODY_MONEY_NOTE)
}
// 走行距離の欄の値: 「¥」「円」の付いた金額だけを外す（「3万5000」のような単位の無い走行距離は残す）
export function replaceExplicitMoney(text: string): string {
  return text.replace(EXPLICIT_RE, BODY_MONEY_NOTE)
}

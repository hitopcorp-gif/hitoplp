// 保存済みの本文 HTML の仕様欄（sp-row）から publishedSpec を読み取る（移行で使う。本文と同じ値になる）。
// 読み取れない項目がある車は null（その車は最初の再公開までは価格を出さない）。他のファイルを読み込まない（移行スクリプトからも使う）

export type SpecFromHtml = {
  name: string
  year: number
  mileage: string
  shaken: string
  hasRepairHistory: boolean
  transmission?: string
  drive?: string
  engine?: string
}

const decode = (s: string) => s.replace(/<[^>]+>/g, '').replace(/&#(\d+);/g, (_, n: string) => String.fromCharCode(Number(n)))
  .replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim()

export function specRows(html: string): Record<string, string> {
  const out: Record<string, string> = {}
  const re = /<span class="sp-k[^"]*">([\s\S]*?)<\/span><span class="sp-v">([\s\S]*?)<\/span>/g
  for (let m = re.exec(html); m; m = re.exec(html)) out[decode(m[1])] = decode(m[2])
  return out
}

function nameOf(html: string): string {
  const ld = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html)
  if (ld) {
    try {
      const data = JSON.parse(ld[1]) as { name?: unknown }
      if (typeof data.name === 'string' && data.name.trim()) return data.name.trim()
    } catch {
      // 壊れた JSON-LD は title から読む
    }
  }
  const t = /<title>([\s\S]*?)<\/title>/.exec(html)
  return t ? decode(t[1]).split(/\s*[|｜]\s*/)[0].trim() : ''
}

export function specFromHtml(html: string): SpecFromHtml | null {
  const rows = specRows(html)
  const year = /^(\d{4})年?$/.exec(rows['年式'] ?? '')
  const repair = rows['修復歴']
  const name = nameOf(html)
  if (!name || !year || rows['走行距離'] === undefined || rows['車検'] === undefined || (repair !== 'あり' && repair !== 'なし')) return null
  return {
    name,
    year: Number(year[1]),
    mileage: rows['走行距離'],
    shaken: rows['車検'],
    hasRepairHistory: repair === 'あり',
    ...(rows['ミッション'] ? { transmission: rows['ミッション'] } : {}),
    ...(rows['駆動方式'] ? { drive: rows['駆動方式'] } : {}),
    ...(rows['エンジン'] ? { engine: rows['エンジン'] } : {}),
  }
}

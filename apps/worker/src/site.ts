// ── 会社の公開情報（hi-top.net の auto.html と同じ値。確認済みの事実だけ）──
export const SITE = {
  origin: 'https://hi-top.net',
  stockBase: 'https://hi-top.net/stock/',
  apiOrigin: 'https://hitoplp-api.hitopcorp.workers.dev',
  adminOrigin: 'https://hitoplp-admin.pages.dev',
  name: 'HI-TOP CORPORATION',
  nameJa: 'ハイトップコーポレーション',
  postal: '806-0012',
  address: '福岡県北九州市八幡西区陣山2-1-12',
  tel: '093-663-9365',
  telHref: 'tel:0936639365',
  hours: '10:00–19:00',
  holiday: '定休日なし（毎日営業）',
  line: 'https://lin.ee/uK3VdVrj',
  carsensor: 'https://www.carsensor.net/shop/fukuoka/204485001/',
  auto: 'https://hi-top.net/auto.html',
  service: 'https://hi-top.net/service/',
  american: 'https://hi-top.net/stock/american/',
  vintage: 'https://hi-top.net/stock/vintage/',
  logo: 'https://hitoplp-api.hitopcorp.workers.dev/api/image/assets/logo.png',
} as const

export const canonicalFor = (slug: string) => `${SITE.stockBase}${slug}`

// HTML の属性・本文に入れる文字の無害化
export const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`)

export const yen = (n: number) => `¥${n.toLocaleString('en-US')}`

// 問い合わせフォームへのボタンの行き先。SITE_LINKS=off の間は引数なし（引数を読む auto.html が出るまで）
export function inquiryUrl(siteLinks: boolean, carName: string, canonical: string): string {
  if (!siteLinks) return `${SITE.auto}#contact`
  const q = new URLSearchParams({ inquiry: 'stock', car: carName, url: canonical })
  return `${SITE.auto}?${q.toString()}#contact`
}

// JSON-LD を <script> に入れる時、</script> 等で抜け出されないようにする
export const jsonForScript = (v: unknown) =>
  JSON.stringify(v).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026')

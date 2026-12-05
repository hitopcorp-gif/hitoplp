import { audioScript, audioStandalone, consultHtml, ctaHtml, footerHtml, navHtml, priceHtml, soldGuideHtml } from './lp-parts'
import { FULL_CSS, PRICE_CSS } from './lp-style'
import { hasMoney, replaceExplicitMoney } from './money'
import { detectMaker } from './makers'
import { canonicalFor, esc, jsonForScript, SITE } from './site'
import type { EffectivePrice } from './pricing'
import type { ListingRow } from './listing'
import type { Flags } from './flags'

// ── 配信時の書き換え（既存23ページは作り直さず、新しく作るページも同じ結果にする）──
// 保存済み HTML は lp-generator.ts が作る決まった形なので、目印の文字列で差し替える。
// 目印が見つからない時は、その部品を差し込まないか外す（音声は両方外す）。

export type RewriteContext = {
  row: ListingRow
  price: EffectivePrice
  flags: Flags
  categoryUrl: string | null // 売約の案内で使う（SITE_LINKS=on の時だけ）
  year: number // フッターの ©（日本時間の年）
}

const WORKER_ADDR = /https:\/\/hitoplp-api\.hitopcorp\.workers\.dev\/(?!api\/)/g
const WORKER_ADDR_ENC = /https%3A%2F%2Fhitoplp-api\.hitopcorp\.workers\.dev%2F(?!api%2F)/gi

// 本文の住所を正規URLへ。canonical・og:url・共有先は常に今のスラッグ
function fixAddresses(html: string, slug: string): string {
  const canonical = canonicalFor(slug)
  return html
    .replace(WORKER_ADDR, SITE.stockBase)
    .replace(WORKER_ADDR_ENC, encodeURIComponent(SITE.stockBase))
    .replace(/https:\/\/hi-top\.net\/stock\/[a-z0-9-]+(?![a-z0-9/-])/g, canonical)
    .replace(/https%3A%2F%2Fhi-top\.net%2Fstock%2F[a-z0-9-]+(?![a-z0-9-]|%2F)/gi, encodeURIComponent(canonical))
}

const unesc = (s: string) => s.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
  .replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')

function extract(html: string, re: RegExp): string {
  const m = re.exec(html)
  return m ? unesc(m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()) : ''
}

export function pageNames(html: string, row: ListingRow): { name: string; nameJa: string } {
  const nameJa = row.nameJa || extract(html, /<p class="hero-name-ja">([\s\S]*?)<\/p>/)
  const name = row.publishedSpec?.name || row.name || extract(html, /<title>([\s\S]*?)\s*\|/)
  return { name, nameJa }
}

export const detailTitle = (displayName: string, year: number) => `${displayName}（${year}年式）｜北九州の中古車｜HI-TOP`

// 説明文の型: 車名・年式・走行距離と、価格の案内（金額は書かない）
export function summaryText(display: string, year: number, mileage: string, sold: boolean, priced: boolean): string {
  // 走行距離の欄に金額が混じっていれば、距離ごと書かない（説明文に金額を出さない）
  const km = hasMoney(mileage) ? '' : mileage.trim()
  const facts = [year ? `${year}年式` : '', km ? `走行距離${km}` : ''].filter(Boolean).join('・')
  const head = facts ? `${display}（${facts}）。` : `${display}。`
  if (sold) return `${head}この車は売約済みです。北九州のハイトップの在庫ページです。`
  return `${head}${priced ? '支払総額と諸条件は在庫ページでご案内しています。' : '価格はお問い合わせください。'}北九州のハイトップで販売中です。`
}

function setMetaContent(html: string, attr: string, key: string, fn: (v: string) => string): string {
  // 保存済みの値に半角の「"」や改行が入っていても、タグの終わり（">の後に次のタグ）までを値として丸ごと置き換える。
  // 値の中に次の <meta や /> が来たらそこで止める（別のタグを食べない）
  const re = new RegExp(`(<meta ${attr}="${key}" content=")((?:(?!<meta\\b|\\/>)[\\s\\S])*?)(">)(?=\\s*<)`, 'g')
  return html.replace(re, (_, a: string, v: string, b: string) => `${a}${esc(fn(unesc(v)))}${b}`)
}

function mileageKm(text: string): number | null {
  const t = text.replace(/[,，\s]/g, '')
  let m = /^([0-9.]+)万km$/i.exec(t)
  if (m) return Math.round(Number(m[1]) * 10000)
  m = /^([0-9]+)km$/i.exec(t)
  return m ? Number(m[1]) : null
}

function jsonLd(ctx: RewriteContext, names: { name: string; nameJa: string }, description: string, image: string): string {
  const { row, price } = ctx
  const maker = detectMaker(names.name, names.nameJa)
  const km = row.publishedSpec ? mileageKm(row.publishedSpec.mileage) : null
  const url = canonicalFor(row.slug)
  const base: Record<string, unknown> = {
    '@context': 'https://schema.org',
    name: names.nameJa || names.name,
    ...(description ? { description } : {}),
    ...(image ? { image } : {}),
    ...(maker ? { brand: { '@type': 'Brand', name: maker.brand } } : {}),
    ...(row.year ? { vehicleModelDate: String(row.year) } : {}),
    ...(km !== null ? { mileageFromOdometer: { '@type': 'QuantitativeValue', value: km, unitCode: 'KMT' } } : {}),
    itemCondition: 'https://schema.org/UsedCondition',
    url,
  }
  const data = price.kind === 'valid'
    ? {
      ...base,
      '@type': ['Product', 'Car'],
      offers: {
        '@type': 'Offer',
        price: price.totalYen,
        priceCurrency: 'JPY',
        availability: row.status === 'sold' ? 'https://schema.org/SoldOut' : 'https://schema.org/InStock',
        itemCondition: 'https://schema.org/UsedCondition',
        url,
        seller: { '@type': 'Organization', name: SITE.name, url: SITE.origin },
      },
    }
    : { ...base, '@type': 'Car' }
  return `<script type="application/ld+json">${jsonForScript(data)}</script>`
}

function audioBlock(html: string, audioUrl: string | null): string {
  const start = html.indexOf('<!-- Audio Player Styles -->')
  const scriptAt = html.indexOf('new Audio(')
  const scriptEnd = scriptAt >= 0 ? html.indexOf('</script>', scriptAt) : -1
  const hasIds = /id="audio-bar"/.test(html) && /id="audio-float"/.test(html) && /id="audio-toggle"/.test(html)
  if (start >= 0 && scriptAt > start && scriptEnd > scriptAt && audioUrl && hasIds) {
    const scriptStart = html.lastIndexOf('<script>', scriptAt)
    return html.slice(0, scriptStart) + audioScript(audioUrl) + html.slice(scriptEnd + '</script>'.length)
  }
  // 音声を出さない・目印が見つからない: ボタンと音源を読むスクリプトの両方を外す
  // （音声があるのに本文に部品が無い時は、外した後で小さな再生ボタンを足す）
  let out = html.replace(/\s*<button id="hero-audio-cta"[\s\S]*?<\/button>/, '')
  const s2 = out.indexOf('<!-- Audio Player Styles -->')
  const a2 = out.indexOf('new Audio(')
  if (s2 >= 0 && a2 > s2) {
    const end = out.indexOf('</script>', a2)
    out = out.slice(0, s2) + out.slice(end + '</script>'.length)
  } else if (a2 >= 0) {
    const ss = out.lastIndexOf('<script', a2)
    const end = out.indexOf('</script>', a2)
    out = out.slice(0, ss) + out.slice(end + '</script>'.length)
  }
  out = out.replace(/<div id="audio-float"[\s\S]*?<\/div>\s*/, '')
  return audioUrl ? out.replace('</body>', `${audioStandalone(audioUrl)}\n</body>`) : out
}

function fillAlts(html: string, name: string): string {
  const s2 = html.indexOf('<!-- SECTION 02 -->')
  const s3 = html.indexOf('<!-- SECTION 03')
  let pos = 0
  return html.replace(/(<div class="di-img">)?(<img [^>]*?)alt=""/g, (m, di: string | undefined, img: string, offset: number) => {
    pos = offset
    const kind = di ? '細部' : s2 >= 0 && s3 > s2 && pos > s2 && pos < s3 ? '内装' : '外装'
    return `${di ?? ''}${img}alt="${esc(`${name} ${kind}`)}"`
  })
}

export function rewriteLp(raw: string, ctx: RewriteContext): string {
  const { row, flags, price } = ctx
  const full = flags.serveMode === 'full'
  const canonical = canonicalFor(row.slug)
  let html = fixAddresses(raw, row.slug)
  const names = pageNames(html, row)
  const display = names.nameJa || names.name
  const image = extract(html, /<meta property="og:image" content="([^"]*)"/)

  // 旧い名前（HI-TOP JOURNAL）は全モードで消す
  html = html.replace(/HI-TOP JOURNAL/g, 'HI-TOP').replace(/<p class="hero-label sans">(?:HI-TOP Journal — )?(\d{4})(?:年式・北九州)?<\/p>/,
    (_, y: string) => `<p class="hero-label sans">${y}年式・北九州${row.status === 'sold' ? '・売約済み' : ''}</p>`)
    .replace(/HI-TOP Journal/g, 'HI-TOP')

  // title・説明文。説明文（meta・og・twitter・JSON-LD）は保存済みの本文から作らず、決まった型から毎回作る
  // （本文の説明文に旧価格が書いてあっても、検索結果・共有に出ない）
  const year = row.year || row.publishedSpec?.year || 0
  const title = detailTitle(display, year)
  html = html.replace(/<title>[\s\S]*?<\/title>/, `<title>${esc(title)}</title>`)
  const description = summaryText(display, year, row.publishedSpec?.mileage ?? '', row.status === 'sold', price.kind === 'valid')
  for (const [attr, key] of [['name', 'description'], ['property', 'og:description'], ['name', 'twitter:description']]) {
    html = setMetaContent(html, attr, key, () => description)
  }
  html = setMetaContent(html, 'property', 'og:title', () => title)
  html = setMetaContent(html, 'name', 'twitter:title', () => title)

  // 構造化データと価格欄は目印に置き換えてから、本文の金額を外す
  html = html.replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/, '<!--HX-LD-->')
  html = html.replace(/<div class="price-blk[^"]*">[\s\S]*?<\/div>/, '<!--HX-PRICE-->')
  // 本文に残る「¥」「円」付きの旧価格は置き換える（旧価格の段は上で場所ごと差し替え済み）。
  // 円の無い「468万」のような社員が書いた表記は判定しない（走行距離などを壊さないため。PR の残りに記載）
  html = replaceExplicitMoney(html)
  html = html.replace('<!--HX-LD-->', jsonLd(ctx, names, description, image))
  html = html.replace('<!--HX-PRICE-->', priceHtml(price, row.publishedSpec))

  // 売約の状態（全モード）／販売中の相談の段（full）
  if (row.status === 'sold') {
    html = html.replace(/<section class="cta">[\s\S]*?<\/section>/, soldGuideHtml(flags.siteLinks, ctx.categoryUrl, full))
  } else if (full) {
    html = html.replace(/<section class="cta">[\s\S]*?<\/section>/, ctaHtml(flags.siteLinks, display, canonical))
    html = html.replace(/(<section class="hero" id="hero">[\s\S]*?<\/section>)/,
      (m) => `${m}\n${consultHtml(flags.siteLinks, display, canonical, 'hx-consult-hero')}`)
  }

  html = audioBlock(html, row.audioKey ? `${SITE.apiOrigin}/api/image/${row.audioKey}` : null)

  if (full) {
    html = html.replace(/<nav class="nav">[\s\S]*?<\/nav>/, navHtml())
    html = html.replace(/<footer>[\s\S]*?<\/footer>/, footerHtml(flags.siteLinks, ctx.year))
    if (names.nameJa) {
      html = html.replace(/<h1 class="hero-name en">([\s\S]*?)<\/h1>/, '<p class="hero-name en">$1</p>')
        .replace(/<p class="hero-name-ja">([\s\S]*?)<\/p>/, '<h1 class="hero-name-ja">$1</h1>')
    }
    html = fillAlts(html, display)
  }
  // JS が無い時も本文が全部見える（.r は JS で表示する作りのため）
  const noJs = '<noscript><style>.r,.r-in{opacity:1!important;transform:none!important}</style></noscript>'
  return html.replace('</head>', `${PRICE_CSS}\n${full ? FULL_CSS : ''}\n${noJs}\n</head>`)
}

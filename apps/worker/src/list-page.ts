import { esc, jsonForScript, SITE } from './site'
import { footerHtml, navHtml } from './lp-parts'
import type { ListingRow } from './listing'
import type { Flags } from './flags'

// ── 在庫一覧（/）とカテゴリ入口（/american・/vintage）の HTML ──
// 一覧・カテゴリには価格を出さない（必要表示事項を並べない代わりに「詳細を見る」だけ）。

export type Card = { row: ListingRow; img: { src: string; srcset: string } }

export type CategoryKey = 'american' | 'vintage'

const CATEGORY_TEXT: Record<CategoryKey, { title: string; h1: string; desc: string; lead: string[]; url: string; crumb: string }> = {
  american: {
    title: '北九州のアメ車（アメリカ車）在庫｜HI-TOP',
    h1: '北九州のアメ車在庫',
    desc: '北九州市八幡西区の HI-TOP が扱うアメリカ車（アメ車）の在庫です。GM・Ford・Chrysler の専用テスターで整備します。',
    lead: [
      '北九州市八幡西区の HI-TOP が扱う、アメリカ車（アメ車）の在庫です。',
      'GM・Ford・Chrysler の専用テスターで診断・整備します。並行車両も、他店でご購入のお車もお受けします。',
    ],
    url: SITE.american,
    crumb: 'アメ車の在庫',
  },
  vintage: {
    title: '北九州のヴィンテージカー在庫｜HI-TOP',
    h1: '北九州のヴィンテージカー在庫',
    desc: '北九州市八幡西区の HI-TOP が扱うヴィンテージカーの在庫です。旧車のレストアもご相談ください。',
    lead: [
      '北九州市八幡西区の HI-TOP が扱う、ヴィンテージカーの在庫です。',
      '旧車のレストアや、純正・カスタムパーツの取り寄せもお受けします。',
    ],
    url: SITE.vintage,
    crumb: 'ヴィンテージカーの在庫',
  },
}

export const LIST_TITLE = '北九州の輸入車・アメ車の在庫｜HI-TOP'
const LIST_DESC = '北九州市八幡西区の HI-TOP の在庫一覧。アメリカ車・ヨーロッパ車・ヴィンテージカー。'

const CSS = `<style>
*,*::before,*::after{box-sizing:border-box;margin:0;padding:0}
body{background:#0A0A0A;color:#F5F5F0;font-family:'Noto Sans JP',sans-serif;font-weight:400;min-height:100vh;font-size:15px}
a{color:inherit;text-decoration:none}img{display:block;width:100%;height:100%;object-fit:cover}
.nav{padding:18px clamp(16px,5vw,80px);display:flex;justify-content:space-between;align-items:center}
.nav-shield{width:44px;height:44px;object-fit:contain}
.hx-brand{display:flex;align-items:center;gap:14px}.hx-rule{width:1px;height:32px;background:rgba(255,255,255,.35)}
.hx-brand-txt{display:flex;flex-direction:column;gap:4px;font-size:12px;letter-spacing:.24em;color:rgba(255,255,255,.85)}
.hx-back{font-size:12px;letter-spacing:.14em;color:rgba(255,255,255,.8);min-height:44px;display:inline-flex;align-items:center}
.head{padding:clamp(48px,9vh,110px) clamp(16px,5vw,80px) clamp(32px,5vh,64px);max-width:1100px}
.head h1{font-size:clamp(28px,4.4vw,52px);font-weight:500;letter-spacing:.06em;line-height:1.3;margin-bottom:18px}
.head p{font-size:15px;line-height:1.9;color:rgba(245,245,240,.8);max-width:680px}
.head .tel{margin-top:18px;display:inline-flex;min-height:44px;align-items:center;border:1px solid rgba(255,255,255,.28);padding:10px 22px;font-size:13px;letter-spacing:.08em}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,300px),1fr));gap:clamp(16px,2.5vw,40px);padding:0 clamp(16px,5vw,80px) 96px}
.empty{padding:24px clamp(16px,5vw,80px) 96px;font-size:14px;color:rgba(245,245,240,.75)}
.card{display:block}.card-img{position:relative;overflow:hidden;aspect-ratio:16/10;background:#111}
.card-body{padding:16px 0 0}.card-year{font-size:12px;letter-spacing:.3em;color:#C4A265;margin-bottom:8px}
.card-name{font-size:clamp(17px,1.8vw,22px);font-weight:500;line-height:1.4;margin-bottom:4px}
.card-sub{font-size:12px;color:rgba(245,245,240,.7);letter-spacing:.06em}
.card-more{margin-top:10px;font-size:12px;letter-spacing:.14em;color:rgba(245,245,240,.85);min-height:44px;display:inline-flex;align-items:center}
.card-sold .card-img img{opacity:.6}
.badge{position:absolute;top:12px;right:12px;background:rgba(10,10,10,.8);border:1px solid rgba(255,255,255,.3);padding:4px 12px;font-size:12px;letter-spacing:.2em}
.hx-ft{border-top:1px solid rgba(255,255,255,.08);padding:48px clamp(16px,5vw,80px)}
.hx-ft p{font-size:12px;color:rgba(245,245,240,.75);line-height:2;letter-spacing:.06em}.hx-ft .hx-ft-name{font-size:14px;color:#F5F5F0}
.hx-ft a{text-decoration:underline;text-underline-offset:3px}.hx-ft-links{display:flex;flex-wrap:wrap;gap:4px 20px}
.hx-ft-links a{min-height:44px;display:inline-flex;align-items:center}
</style>`

function cardHtml(c: Card, i: number): string {
  const sold = c.row.status === 'sold'
  const name = c.row.nameJa || c.row.name
  const priority = i === 0 ? ' loading="eager" fetchpriority="high"' : ' loading="lazy"'
  const img = c.img.src
    ? `<img src="${esc(c.img.src)}"${c.img.srcset ? ` srcset="${esc(c.img.srcset)}" sizes="(max-width: 640px) 100vw, 33vw"` : ''} alt="${esc(`${name} 外装`)}"${priority}>`
    : ''
  return `<a class="card${sold ? ' card-sold' : ''}" href="${SITE.stockBase}${c.row.slug}">
  <div class="card-img">${img}${sold ? '<span class="badge">SOLD</span>' : ''}</div>
  <div class="card-body">
    <p class="card-year">${c.row.year ? `${c.row.year}年式` : ''}</p>
    <h2 class="card-name">${esc(name)}</h2>
    ${c.row.nameJa && c.row.name ? `<p class="card-sub">${esc(c.row.name)}</p>` : ''}
    <span class="card-more">${sold ? '売約済み・詳細を見る' : '詳細を見る'} →</span>
  </div>
</a>`
}

type ShellOpts = { title: string; desc: string; canonical: string; h1: string; lead: string[]; cards: Card[]; ld: unknown[]; flags: Flags; year: number; showTel: boolean }

function shell(o: ShellOpts): string {
  const full = o.flags.serveMode === 'full'
  const body = o.cards.length > 0
    ? `<div class="grid">${o.cards.map(cardHtml).join('')}</div>`
    : '<p class="empty">ただいま掲載中のお車はありません。お探しの車があれば、お電話でご相談ください。</p>'
  return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${esc(o.title)}</title>
<meta name="description" content="${esc(o.desc)}">
<link rel="canonical" href="${o.canonical}">
<meta property="og:type" content="website">
<meta property="og:title" content="${esc(o.title)}">
<meta property="og:description" content="${esc(o.desc)}">
<meta property="og:url" content="${o.canonical}">
<meta property="og:image" content="${SITE.logo}">
<meta property="og:site_name" content="${SITE.name}">
<meta property="og:locale" content="ja_JP">
${o.ld.map((d) => `<script type="application/ld+json">${jsonForScript(d)}</script>`).join('\n')}
<script async src="https://www.googletagmanager.com/gtag/js?id=G-95LD1B13QH"></script>
<script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments)}gtag('js',new Date());gtag('config','G-95LD1B13QH');</script>
${CSS}
</head>
<body>
${full ? navHtml() : `<nav class="nav"><a href="${SITE.origin}/"><img src="${SITE.logo}" class="nav-shield" alt="HI-TOP"></a></nav>`}
<header class="head">
  <h1>${esc(o.h1)}</h1>
  ${o.lead.map((p) => `<p>${esc(p)}</p>`).join('\n  ')}
  ${o.showTel ? `<a class="tel" href="${SITE.telHref}">電話で相談する ${SITE.tel}</a>` : ''}
</header>
${body}
${full ? footerHtml(o.flags.siteLinks, o.year) : `<footer class="hx-ft"><p>${SITE.name}　〒${SITE.postal} ${SITE.address}　TEL <a href="${SITE.telHref}">${SITE.tel}</a></p></footer>`}
</body>
</html>`
}

const sortRows = (cards: Card[]) => [...cards].sort((a, b) => Number(a.row.status === 'sold') - Number(b.row.status === 'sold'))

function itemList(cards: Card[]) {
  return {
    '@type': 'ItemList',
    itemListElement: cards.map((c, i) => ({ '@type': 'ListItem', position: i + 1, url: `${SITE.stockBase}${c.row.slug}`, name: c.row.nameJa || c.row.name })),
  }
}

export function renderList(cards: Card[], flags: Flags, year: number): string {
  const sorted = sortRows(cards)
  return shell({
    title: LIST_TITLE, desc: LIST_DESC, canonical: SITE.stockBase, h1: '北九州の輸入車在庫',
    lead: ['アメリカ車・ヨーロッパ車・ヴィンテージカー。気になるお車は、詳細のページからご相談ください。'],
    cards: sorted, flags, year, showTel: false,
    ld: [{ '@context': 'https://schema.org', '@type': 'CollectionPage', name: LIST_TITLE, url: SITE.stockBase, mainEntity: itemList(sorted) }],
  })
}

export function renderCategory(key: CategoryKey, cards: Card[], flags: Flags, year: number): string {
  const t = CATEGORY_TEXT[key]
  const sorted = sortRows(cards)
  const lead = [...t.lead]
  if (flags.siteLinks && flags.serveMode === 'full') lead.push('整備・車検のご相談は「整備・車検」のページもご覧ください（hi-top.net/service/）。')
  return shell({
    title: t.title, desc: t.desc, canonical: t.url, h1: t.h1, lead, cards: sorted, flags, year, showTel: true,
    ld: [
      { '@context': 'https://schema.org', '@type': 'CollectionPage', name: t.title, url: t.url, mainEntity: itemList(sorted) },
      {
        '@context': 'https://schema.org', '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'ホーム', item: `${SITE.origin}/` },
          { '@type': 'ListItem', position: 2, name: '在庫一覧', item: SITE.stockBase },
          { '@type': 'ListItem', position: 3, name: t.crumb, item: t.url },
        ],
      },
    ],
  })
}

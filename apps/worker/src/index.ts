import { Hono } from 'hono'
import { cors } from 'hono/cors'
import Anthropic from '@anthropic-ai/sdk'
import { generateLpHtml } from './lp-generator'
import { requireAdmin, requireStaff } from './auth'
import { isPublicObjectKey, normalizeContentType, storedContentType, uploadRuleFor, SLUG_PATTERN } from './upload-policy'
import { isListedLp, LpIndexConflictError, LpIndexUnreadableError, parseLpIndexUpdate, updateLpIndex } from './lp-index'
import { SITUATION_DEFAULT_COLOR } from './types'
import { checkFal, FalError, isFalKind, isFalRequestId, isOwnImageUrl, submitFal } from './fal'
import type {
  Vehicle,
  CarBasicInfo,
  CarPhoto,
  ColorTemplate,
  GeneratedContent,
  Situation,
} from './types'

type Env = {
  ANTHROPIC_API_KEY: string
  ELEVENLABS_API_KEY: string
  ELEVENLABS_VOICE_ID: string
  FAL_KEY: string             // secret（fal.ai の鍵。管理画面には置かない）
  ADMIN_API_KEY: string
  ALLOWED_ORIGIN: string
  FIREBASE_PROJECT_ID: string // wrangler.toml [vars]
  ALLOWED_UIDS: string        // wrangler.toml [vars]（管理画面に入れる Firebase UID をカンマ区切り）
  ADMIN_WRITES?: string       // wrangler.toml [vars]。"off" の時だけ書き込みの道を止める（切替の間の停止スイッチ）
  IMAGES: R2Bucket
}

const app = new Hono<{ Bindings: Env }>()

app.use('*', async (c, next) => {
  return cors({ origin: '*', allowMethods: ['POST', 'GET', 'PUT', 'DELETE', 'OPTIONS'] })(c, next)
})

app.get('/health', (c) => c.json({ ok: true }))

// 切替の間の停止スイッチ（設計書 v6.30 §6-2 ①）。ADMIN_WRITES=off の時は、書き込み・生成の道を認証より前に
// 503 で断る（R2 に何も書かない）。配信と読み取りは今のまま
const WRITE_PATHS = /^\/api\/(?:upload\/|lp-index$|tts$|fal\/|admin\/lp\/create$)/
app.use('*', async (c, next) => {
  const writes = c.req.method === 'PUT' || c.req.method === 'POST' || c.req.method === 'DELETE'
  if (writes && (c.env.ADMIN_WRITES ?? '').trim().toLowerCase() === 'off' && WRITE_PATHS.test(c.req.path)) {
    return c.json({ error: 'ただいま更新を止めています。少し時間をおいてから、もう一度お試しください。' }, 503)
  }
  return next()
})

// LPの公開アドレス。hi-top.net/stock/ の取り次ぎ（FIWサーバーのPHP）が中身をこの Worker から取って見せる。
// 保存済みHTMLの workers.dev の住所（canonical・共有リンク・一覧へ戻る）は配信時にこちらへ書き換える。
// 画像・音声（/api/...）は書き換えない。既存のLPも作り直さずにそろう。
const PUBLIC_LP_BASE = 'https://hi-top.net/stock/'
const toPublicLpAddresses = (html: string) =>
  html
    .replace(/https:\/\/hitoplp-api\.hitopcorp\.workers\.dev\/(?!api\/)/g, PUBLIC_LP_BASE)
    .replace(/https%3A%2F%2Fhitoplp-api\.hitopcorp\.workers\.dev%2F(?!api%2F)/gi, encodeURIComponent(PUBLIC_LP_BASE))

// ── LP一覧ギャラリーページ ──
app.get('/', async (c) => {
  const obj = await c.env.IMAGES.get('lp/index.json')
  type Entry = { slug: string; name: string; nameJa: string; year: number; price: string; heroUrl: string; status?: 'published' | 'sold' }
  const entries: Entry[] = obj ? await obj.json() : []

  // Sort: published first, then sold
  const sorted = entries.sort((a, b) => {
    if (a.status === 'sold' && b.status !== 'sold') return 1
    if (a.status !== 'sold' && b.status === 'sold') return -1
    return 0 // preserve existing order within same status
  })

  // 一覧の文字はそのままHTMLに入るので、記号を無害化する（hi-top.net/stock/ でも同じものを見せる）
  const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`)
  const cards = sorted.filter(e => SLUG_PATTERN.test(e.slug)).map(e => {
    const isSold = e.status === 'sold'
    const heroUrl = typeof e.heroUrl === 'string' && e.heroUrl.startsWith('https://') ? e.heroUrl : ''
    return `
    <a class="card${isSold ? ' card-sold' : ''}" href="/${e.slug}">
      <div class="card-img">
        ${heroUrl ? `<img src="${esc(heroUrl)}" alt="${esc(e.name)}" loading="lazy">` : '<div class="card-img-placeholder"></div>'}
        <div class="card-img-grad"></div>
        ${isSold ? '<div class="card-sold-badge sans">SOLD</div>' : ''}
      </div>
      <div class="card-body">
        <p class="card-year sans">${esc(e.year)}</p>
        <h2 class="card-name en">${esc(e.name)}</h2>
        ${e.nameJa ? `<p class="card-name-ja">${esc(e.nameJa)}</p>` : ''}
        <p class="card-price en">${isSold ? 'SOLD' : esc(e.price)}</p>
      </div>
    </a>`
  }).join('')

  const html = `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>HI-TOP JOURNAL — Selection</title>
<meta name="description" content="HI-TOP CORPORATIONが選び抜いた一台。福岡・北九州。">
<link rel="canonical" href="${PUBLIC_LP_BASE}">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://api.fontshare.com/v2/css?f[]=satoshi@700,400,300&display=swap" rel="stylesheet">
<link href="https://fonts.googleapis.com/css2?family=Shippori+Mincho+B1:wght@400;500&family=Cormorant+Garamond:ital,wght@1,300&family=Noto+Sans+JP:wght@300;400&display=swap" rel="stylesheet">
<style>
*,*::before,*::after{box-sizing:border-box;margin:0;padding:0}
html{scroll-behavior:smooth}
body{background:#0A0A0A;color:#F5F5F0;font-family:'Shippori Mincho B1',serif;font-weight:300;min-height:100vh}
a{text-decoration:none;color:inherit}
img{display:block;width:100%;height:100%;object-fit:cover}
.sans{font-family:'Noto Sans JP',sans-serif}

/* NAV */
.nav{padding:18px clamp(24px,5vw,80px);display:flex;justify-content:space-between;align-items:center}
.nav-brand{display:flex;flex-direction:column;align-items:center;gap:6px;text-decoration:none}
.nav-shield{width:44px;height:44px;object-fit:contain}
.nav-logo{font-family:'Satoshi',sans-serif;font-size:9px;font-weight:400;letter-spacing:0.28em;color:rgba(255,255,255,0.7);text-transform:uppercase;line-height:1}
.nav-tag{font-family:'Noto Sans JP',sans-serif;font-size:8px;letter-spacing:0.45em;color:rgba(255,255,255,0.25);text-transform:uppercase}

/* HERO */
.hero{padding:clamp(80px,12vh,140px) clamp(24px,5vw,80px) clamp(40px,6vh,80px)}
.hero-label{font-family:'Noto Sans JP',sans-serif;font-size:8px;letter-spacing:0.65em;color:#C4A265;margin-bottom:24px}
.hero-title{font-family:'Satoshi',sans-serif;font-weight:700;letter-spacing:-0.02em;font-size:clamp(36px,5.5vw,72px);line-height:1.0;color:#fff;margin-bottom:20px}
.hero-sub{font-family:'Shippori Mincho B1',serif;font-weight:200;font-size:clamp(13px,1.1vw,15px);color:rgba(245,245,240,0.35);letter-spacing:0.08em}

/* GRID */
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(clamp(280px,30vw,420px),1fr));gap:clamp(16px,2.5vw,40px);padding:0 clamp(24px,5vw,80px) 120px}
.empty{padding:80px clamp(24px,5vw,80px);font-family:'Noto Sans JP',sans-serif;font-size:12px;color:rgba(255,255,255,0.2);letter-spacing:0.2em}

/* CARD */
.card{display:block;cursor:pointer;transition:opacity 0.3s}
.card:hover{opacity:0.85}
.card-img{position:relative;overflow:hidden;aspect-ratio:16/10}
.card-img img{transition:transform 8s ease}
.card:hover .card-img img{transform:scale(1.04)}
.card-img-placeholder{width:100%;height:100%;background:#111}
.card-img-grad{position:absolute;inset:0;background:linear-gradient(to bottom,transparent 50%,rgba(0,0,0,0.4))}
.card-body{padding:20px 0 0}
.card-year{font-family:'Noto Sans JP',sans-serif;font-size:9px;letter-spacing:0.4em;color:#C4A265;margin-bottom:8px}
.card-name{font-family:'Satoshi',sans-serif;font-weight:700;letter-spacing:-0.02em;font-size:clamp(18px,2vw,26px);line-height:1.1;color:#F5F5F0;margin-bottom:6px}
.card-name-ja{font-family:'Shippori Mincho B1',serif;font-weight:200;font-size:11px;color:rgba(245,245,240,0.3);letter-spacing:0.2em;margin-bottom:10px}
.card-price{font-family:'Satoshi',sans-serif;font-weight:300;font-size:clamp(14px,1.5vw,18px);color:rgba(245,245,240,0.55)}
.card-sold{opacity:0.6}
.card-sold:hover{opacity:0.5}
.card-sold-badge{position:absolute;top:12px;right:12px;background:rgba(10,10,10,0.75);backdrop-filter:blur(8px);border:1px solid rgba(255,255,255,0.15);padding:4px 14px;font-size:10px;letter-spacing:0.25em;color:rgba(255,255,255,0.6);z-index:2}

/* FOOTER */
footer{border-top:1px solid rgba(255,255,255,0.05);padding:40px clamp(24px,5vw,80px);display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:16px}
footer p{font-family:'Satoshi',sans-serif;font-weight:300;font-size:10px;color:rgba(255,255,255,0.2);letter-spacing:0.15em}

@media(max-width:640px){
  .grid{grid-template-columns:1fr}
  footer{flex-direction:column;text-align:center}
  .nav-shield{width:32px;height:32px}
  .nav-logo{font-size:7px;letter-spacing:0.22em}
  .nav-brand{gap:4px}
}
</style>
</head>
<body>
<nav class="nav">
  <a href="https://hi-top.net" class="nav-brand">
    <img src="https://hitoplp-api.hitopcorp.workers.dev/api/image/assets/logo.png" class="nav-shield" alt="HI-TOP">
    <span class="nav-logo">HI-TOP JOURNAL</span>
  </a>
  <span class="nav-tag sans">Selection</span>
</nav>
<div class="hero">
  <p class="hero-label sans">Current Selection</p>
  <h1 class="hero-title en">One Car.<br>One Story.</h1>
  <p class="hero-sub">HI-TOP CORPORATIONが選び抜いた、今この一台。</p>
</div>
${entries.length > 0
  ? `<div class="grid">${cards}</div>`
  : '<p class="empty">現在公開中の車両はありません。</p>'}
<footer>
  <a href="https://hi-top.net" style="text-decoration:none;"><p class="en">HI-TOP CORPORATION</p></a>
  <p class="sans">福岡県北九州市 ｜ <a href="https://hi-top.net" style="color:inherit;border-bottom:1px solid rgba(255,255,255,0.15);">hi-top.net</a></p>
</footer>
</body>
</html>`

  return c.html(html)
})

// ── LP配信（R2から静的HTML） ──
app.get('/:slug{[a-z0-9-]+}', async (c) => {
  const slug = c.req.param('slug')
  const obj = await c.env.IMAGES.get(`lp/${slug}.html`)
  if (!obj) return c.notFound()

  const headers = new Headers()
  headers.set('content-type', 'text/html; charset=utf-8')
  headers.set('cache-control', 'no-cache, must-revalidate')

  // 住所を hi-top.net/stock/ にするのは在庫一覧に載った車（公開中・SOLD）だけ。
  // 下書きは hi-top.net では404なので、住所はそのまま返し、検索にも載せない
  let listed: boolean
  try {
    listed = await isListedLp(c.env.IMAGES, slug)
  } catch (e) {
    console.error('lp/index.json unreadable while serving LP:', String(e))
    return c.text('ただいまこのページを表示できません。少し時間をおいてもう一度お試しください。', 503, { 'Retry-After': '120' })
  }
  const html = await obj.text()
  if (!listed) {
    headers.set('x-robots-tag', 'noindex')
    return new Response(html, { headers })
  }
  return new Response(toPublicLpAddresses(html), { headers })
})

// ── 画像アップロード（直接R2へ）──
//    認証必須。書けるキーの形・種類・大きさは upload-policy.ts の一覧だけ。
app.put('/api/upload/:key{.+}', requireStaff, async (c) => {
  const key = c.req.param('key')
  const rule = uploadRuleFor(key)
  if (!rule) return c.json({ error: 'key not allowed' }, 400)

  const contentType = normalizeContentType(c.req.header('content-type'))
  if (!rule.contentTypes.includes(contentType)) {
    return c.json({ error: `content-type not allowed for this key: ${contentType || '(none)'}` }, 415)
  }
  const declared = Number(c.req.header('content-length') ?? '0')
  if (declared > rule.maxBytes) return c.json({ error: 'too large' }, 413)

  const body = await c.req.arrayBuffer()
  if (body.byteLength > rule.maxBytes) return c.json({ error: 'too large' }, 413)
  if (body.byteLength === 0 && !rule.allowEmpty) return c.json({ error: 'empty body' }, 400)
  const storeAs = storedContentType(rule, contentType, new Uint8Array(body, 0, Math.min(16, body.byteLength)))
  if (!storeAs) return c.json({ error: `body does not look like ${contentType}` }, 415)

  await c.env.IMAGES.put(key, body, {
    httpMetadata: { contentType: storeAs },
  })

  return c.json({ key, url: `/api/image/${key}` })
})

// ── LP一覧（lp/index.json）の追加・差し替え・削除 ──
//    body: { slug, entry: LpIndexEntry | null }（null は一覧から外す）
app.post('/api/lp-index', requireStaff, async (c) => {
  let raw: unknown
  try {
    raw = await c.req.json()
  } catch {
    return c.json({ error: 'invalid JSON body' }, 400)
  }
  const update = parseLpIndexUpdate(raw)
  if (typeof update === 'string') return c.json({ error: update }, 400)

  try {
    const { count } = await updateLpIndex(c.env.IMAGES, update)
    return c.json({ ok: true, count })
  } catch (e) {
    if (e instanceof LpIndexUnreadableError) return c.json({ error: e.message }, 500)
    if (e instanceof LpIndexConflictError) return c.json({ error: e.message }, 409)
    throw e
  }
})

// ── 画像取得 ──
app.get('/api/image/:key{.+}', async (c) => {
  const key = c.req.param('key')
  if (!isPublicObjectKey(key)) return c.notFound()
  const obj = await c.env.IMAGES.get(key)
  if (!obj) return c.notFound()

  const headers = new Headers()
  obj.writeHttpMetadata(headers)
  // 保存時の種類のとおりに扱わせる（ブラウザに中身から推測させない）
  headers.set('x-content-type-options', 'nosniff')

  // Ensure content-type is always set (Mac Safari rejects images without it)
  if (!headers.has('content-type')) {
    const ext = key.split('.').pop()?.toLowerCase()
    const mimeMap: Record<string, string> = {
      jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png',
      webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml',
      heic: 'image/heic', heif: 'image/heif', avif: 'image/avif',
      mp3: 'audio/mpeg', mp4: 'video/mp4', json: 'application/json', html: 'text/html',
    }
    headers.set('content-type', mimeMap[ext ?? ''] ?? 'image/jpeg')
  }

  // index.json changes frequently — don't cache it; images are immutable — cache forever
  headers.set('cache-control', key === 'lp/index.json'
    ? 'no-cache, no-store, must-revalidate'
    : 'public, max-age=31536000')

  return new Response(obj.body, { headers })
})

// ── fal.ai の生成（SNS用の縦長画像・リール動画）──
//    POST で依頼を出し、GET で終わるまで様子を聞く（動画は5〜10分かかるので、1回の通信で待たない）。
const OWN_API_ORIGIN = 'https://hitoplp-api.hitopcorp.workers.dev'

function falFailure(e: unknown): { error: string; status: 502 | 500 } {
  const error = e instanceof Error ? e.message : String(e)
  console.error('fal.ai error:', error)
  return { error, status: e instanceof FalError ? 502 : 500 }
}

app.post('/api/fal/:kind', requireStaff, async (c) => {
  const kind = c.req.param('kind')
  if (!isFalKind(kind)) return c.notFound()
  if (!c.env.FAL_KEY) return c.json({ error: 'fal.ai の鍵（FAL_KEY）が Worker に設定されていません' }, 500)
  let body: { imageUrl?: unknown }
  try {
    body = await c.req.json()
  } catch {
    return c.json({ error: 'invalid JSON body' }, 400)
  }
  const origins = [OWN_API_ORIGIN, new URL(c.req.url).origin]
  if (!isOwnImageUrl(body.imageUrl, origins)) {
    return c.json({ error: 'imageUrl はこの Worker の /api/image/ の画像だけ使えます' }, 400)
  }
  try {
    const requestId = await submitFal(c.env.FAL_KEY, kind, body.imageUrl)
    return c.json({ requestId })
  } catch (e) {
    const { error, status } = falFailure(e)
    return c.json({ error }, status)
  }
})

app.get('/api/fal/:kind/:requestId', requireStaff, async (c) => {
  const kind = c.req.param('kind')
  const requestId = c.req.param('requestId')
  if (!isFalKind(kind) || !isFalRequestId(requestId)) return c.notFound()
  if (!c.env.FAL_KEY) return c.json({ error: 'fal.ai の鍵（FAL_KEY）が Worker に設定されていません' }, 500)
  try {
    return c.json(await checkFal(c.env.FAL_KEY, kind, requestId))
  } catch (e) {
    const { error, status } = falFailure(e)
    return c.json({ error }, status)
  }
})

// ── カーセンサー等URLから車両情報スクレイプ ──
app.post('/api/scrape', requireStaff, async (c) => {
  const { url } = await c.req.json<{ url: string }>()
  if (!url) return c.json({ error: 'url required' }, 400)
  if (typeof url !== 'string' || url.length > 2000 || !/^https?:\/\//i.test(url)) {
    return c.json({ error: 'url must be an http(s) URL' }, 400)
  }

  let html: string
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept-Language': 'ja,en;q=0.9',
      },
    })
    if (!res.ok) return c.json({ error: `fetch failed: ${res.status}` }, 400)
    html = await res.text()
  } catch (e) {
    return c.json({ error: 'URL取得に失敗しました' }, 400)
  }

  // HTMLタグ除去・圧縮
  const text = html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, 8000)

  const client = new Anthropic({ apiKey: c.env.ANTHROPIC_API_KEY })

  try {
    const message = await client.messages.create({
      model: 'claude-haiku-4-5-20251001',
      max_tokens: 1024,
      messages: [{
        role: 'user',
        content: `以下の中古車販売ページのテキストから車両情報を抽出してください。
必ずJSON形式のみで返してください。前置き・説明文は不要。

${text}

以下のJSON形式で返してください：
{
  "name": "車名フルネーム（英語表記、例: Land Rover Defender 110 X-Dynamic HSE）",
  "year": 年式（数値、西暦）,
  "mileage": "走行距離（例: 3.0万km）",
  "price": "価格（例: ¥9,770,000）。ASKまたは価格応相談の場合はnull",
  "isAsk": 価格がASK/応相談ならtrue,
  "shaken": "車検（例: 2026年10月）",
  "transmission": "AT / MT / CVT / DCT / other のいずれか",
  "drive": "駆動方式（例: AWD）",
  "engine": "エンジン（例: 2.0L 直列4気筒 ターボ）",
  "maxPower": "最高出力（例: 300ps / 5,500rpm）または null",
  "maxTorque": "最大トルク（例: 400Nm / 2,000rpm）または null",
  "hasRepairHistory": 修復歴ありならtrue、なしならfalse
}`,
      }],
    })

    const text2 = message.content[0].type === 'text' ? message.content[0].text : ''
    const jsonMatch = text2.match(/\{[\s\S]*\}/)
    if (!jsonMatch) return c.json({ error: 'parse failed' }, 500)

    return c.json(JSON.parse(jsonMatch[0]))
  } catch (e) {
    console.error('Scrape error:', e)
    return c.json({ error: 'AI抽出に失敗しました' }, 500)
  }
})

// ── LP記事生成のシステムプロンプト（/api/generate と /api/admin/lp/create で共有）──
const LP_SYSTEM_PROMPT = `あなたはLEONやCar Magazineに寄稿する自動車ジャーナリスト。
HI-TOP CORPORATIONが福岡・北九州で手がけた1台について記事を書く。
哲学：「My Passion is One Code」——1台だけを選び抜く店だ。

【文章スタイル：LEONジャーナリスト文体】
「実は〜」「知られていないのが〜」「〜という事実がある」「意外なことに〜」
——読者が「へえ、そうだったのか」と膝を打つ事実と豆知識を文章の核に置く。

技術的な事実 → 読者の驚き → この個体への着地、という流れで書く。

【文章の例】
「新型Defenderがアルミモノコックを採用した時、旧来のオフローダーファンは
 眉をひそめた。だが実は、このボディこそが全てを変えた。錆びない。軽い。
 剛性の取り方が根本から違う。そのアルミの地肌に纏わせたサテングレーは、
 従来の塗装では出せない深みを出す。光の角度で表情を変える。それがHI-TOPの選択だ。」

「ランドローバーの開発チームが2リッター直4をDefenderに積んだ理由を、
 批判した人が多かった。だが低回転域から500Nm近いトルクを絞り出すこの設計は、
 実は都市部での扱いやすさと高速の余裕を同時に解決した答えだった。
 3万kmという距離は、まだこのエンジンが本来のキャラクターを見せていない時期だ。」

【ルール】
- モデル固有の技術・歴史・開発背景の豆知識を必ず盛り込む
- 「実は」「意外にも」的な"知識の驚き"を1セクションに最低1つ入れる
- 豆知識はHI-TOPカスタムまたはこの個体に必ず着地させる
- 一文は短く（最長50字）。体言止め多用
- 五感描写（視覚・音・振動・温度）を入れる
- スペック数値は文中に自然に溶け込ませる
- 「あなた」不使用

【禁止】
圧倒的、至高、官能的、ラグジュアリーな、プレミアムな、極上、贅沢、珠玉、
唯一無二、最高峰、「まさに」「まるで」「特別な体験」「非日常」

必ずJSON形式のみで回答。前置き・後書き・説明文は一切不要。`

// ── シチュエーション別プロンプト（apps/web/src/lib/ai.ts のミラー）──
const SITUATION_PROMPTS: Record<Situation, string> = {
  city: '都市の風景の中での存在感。信号待ち、合流、駐車場。周囲の視線。',
  coast: '風、光、水平線。窓を開けた空気の変化。ゆったりとした時間。',
  travel: '距離と時間の感覚。景色の変化。目的地は書かない。過程を書く。荷物、同乗者の快適性。',
  night: '光と影のコントラスト。街灯、ヘッドライト、ネオン。音は低く、空気は冷たい。',
  speed: '加速、ブレーキング、コーナリング。Gの描写。排気音の変化。法定速度内。',
  possession: 'ガレージ、ディテール、歴史。素材感。年月の味わい。眺める時間の価値。',
}

const SITUATION_LABELS: Record<Situation, string> = {
  city: '街を走る',
  coast: '海岸線を流す',
  travel: '旅に出る',
  night: '夜を纏う',
  speed: '速さを味わう',
  possession: '所有する歓び',
}

// ── basicInfo + situation + colorTemplate から /api/generate に渡す prompt を組み立てる
//    （apps/web/src/lib/ai.ts の generateContent と完全一致 = ナレーション 1500-1800字 + ElevenLabs v3 タグ付き）──
function buildLpUserPrompt(
  basicInfo: CarBasicInfo,
  situation: Situation,
  colorTemplate: ColorTemplate,
): string {
  return `
━━ 車両データ ━━
車名: ${basicInfo.name}
年式: ${basicInfo.year}年
走行距離: ${basicInfo.mileage}
修復歴: ${basicInfo.hasRepairHistory ? 'あり' : 'なし'}
車検: ${basicInfo.shaken}
ミッション: ${basicInfo.transmission}
駆動方式: ${basicInfo.drive}
エンジン: ${basicInfo.engine}${basicInfo.maxPower ? `\n最高出力: ${basicInfo.maxPower}` : ''}${basicInfo.maxTorque ? `\n最大トルク: ${basicInfo.maxTorque}` : ''}
価格: ${basicInfo.isAsk ? 'ASK' : basicInfo.price}

━━ HI-TOPカスタム内容 ━━
${basicInfo.customContent}

━━ シチュエーション ━━
${SITUATION_LABELS[situation]}：${SITUATION_PROMPTS[situation]}
${basicInfo.tagline ? `\n一行コピー指定: ${basicInfo.tagline}` : ''}
カラーテンプレート: ${colorTemplate}

以下のJSON形式で出力してください（他のテキスト不要）：
{
  "nameJa": "（車名の日本語表記。例: ランドローバー ディフェンダー 110 / ポルシェ 911 カレラ）",
  "subtitle": "（15〜25文字。車の本質を詩的に）",
  "englishCopy": "（2〜4 words）",
  "section1": {
    "title": "（英語1word）",
    "subtitle": "（日本語10〜20文字）",
    "story": "（300〜400文字。このモデル固有の設計哲学・エンジニアリングの豆知識・歴史的背景を入れつつ、HI-TOPカスタムと五感描写で結びつける）"
  },
  "section2": {
    "title": "（英語1word）",
    "subtitle": "（日本語10〜20文字）",
    "story": "（300〜400文字。走り・機能・スペックの話をモデル固有の特性と絡めて書く）"
  },
  "section3": {
    "title": "（英語1word）",
    "subtitle": "（日本語10〜20文字）",
    "details": [
      {"caption": "（10〜20文字）", "description": "（70〜90文字。カスタムの技術的な背景や面白い事実を含める）"},
      {"caption": "（10〜20文字）", "description": "（70〜90文字）"},
      {"caption": "（10〜20文字）", "description": "（70〜90文字）"},
      {"caption": "（10〜20文字）", "description": "（70〜90文字）"}
    ]
  },
  "pullQuote1": "（20〜40文字。このモデルの本質を突いた、思わず膝を打つ一文）",
  "pullQuote2": "（20〜40文字、任意）",
  "igCaption": "（Instagram投稿文。300文字以内。改行OK）",
  "igHashtags": "（ハッシュタグ5個以内。車種名、ブランド名、#HiTopCorp を優先。汎用タグ（#car #luxury）は使わない）",
  "tweetText": "（140文字以内のツイート文）",
  "reelNarration": "（15秒リール用ナレーション。【重要】タグ・ポーズを除いた本文は必ず60〜70文字以内。これを超えると15秒に収まらない。短く、鋭く。ルール：車名から始めない。記事の中で最もインパクトのある一節から入る。「実は…」「一切の…」「残ったのは…」のような、聴いた人が「ん？何の話？」と止まるフックから始める。【構成】フック1文＋補足1文＋ブランドメッセージ。合計2〜3文。それ以上は長すぎる。【締めくくり】最後にブランドメッセージを入れる。必ず「ハイトップコーポレーション」のフルネームと「マイ パッション イズ ワン コード」を含めること。ElevenLabs v3オーディオタグ付き。冒頭は [confident] で始める。締めは [pause 1s][calm] でブランドメッセージ。数字はすべてカタカナ読みで書く。参考例（これがちょうど15秒）：[confident] 実は、クロスオーバーSUVという言葉は存在しなかった。[pause 0.8s] ハリアーが創り出した概念だ。[pause 1s][calm] ハイトップコーポレーション。[pause 0.5s] マイ パッション イズ ワン コード。）",
  "seo": {
    "metaDescription": "（60〜120文字。検索結果に表示される説明文。車名・年式・特徴を自然に含める。HI-TOP CORPORATIONの名前も入れる）",
    "keywords": "（カンマ区切り10〜15個。車名、ブランド、車種カテゴリ、年式、特徴的なスペック、HI-TOP等）",
    "ogDescription": "（80〜120文字。SNSシェア時の説明文。感性に訴える表現で。subtitleより詳しく）"
  },
  "narrationText": "（音声読み上げ用テキスト。【絶対遵守】文字数は最低1500文字、最大1800文字（タグ・空白含む）。1500文字未満は失敗とみなす。記事全体（section1+2+3+pullQuote+締めエピソード）を1つの連続したナレーションとして再構成し、十分なボリュームで書ききること。【重要：数字の読み方】音声合成が正しく読めるよう、数字はすべて日本語の読みで書くこと。数字はカタカナで音を書くこと。例: 2.0→ニーテンゼロ、V8→ブイハチ、4WD→ヨンダブリューディー、300ps→サンビャクピーエス、6速→ロクソク、1960年→センキュウヒャクロクジュウネン、110→ヒャクジュウ。アルファベット略語もカタカナで書く（AMG→エーエムジー、GT→ジーティー）。固有名詞の読み：HI-TOP→ハイトップ、HI-TOP JOURNAL→ハイトップジャーナル、HI-TOP CORPORATION→ハイトップコーポレーション。以下のElevenLabs v3オーディオタグを適切に挿入すること：[calm]落ち着いたトーン（本文ベース）、[whispers]囁き（五感の繊細な描写）、[confident]自信のあるトーン（プルクォート・決め台詞）、[slow pace]ゆっくり（冒頭・重要フレーズ）、[pause Xs]間（セクション間に1〜2秒）。冒頭は[deep, authoritative]＋[pause 1.5s]で車名から始め、セクション間に[pause 1.5s]を入れ、プルクォートは[confident]で読む。【構成・文字数の目安】①冒頭の車名導入: 50字前後 → ②section1の物語展開（モデル固有の歴史・豆知識・五感描写）: 350-450字 → ③section2の物語展開（走り・スペック・カスタム）: 350-450字 → ④section3のディテール語り: 200-300字 → ⑤pullQuote 響き直し: 50-100字 → ⑥締めエピソード（情景・人生のワンシーン）: 300-400字 → ⑦ブランドメッセージ: 100字前後。合計1500-1800字。【締めくくり】ナレーション終盤は2段構成にする。①[calm]または[whispers]で、この車にまつわるジーンとくる短いエピソードや情景描写を入れる（3〜5文）。その車が誰かの人生の一場面にどう寄り添うか、オーナーになった未来の一瞬、あるいはこの車が歩んできた時間への敬意など。聴いている人の心に残る小話にすること。毎回まったく異なるストーリーで。②その後[pause 1.5s]を挟み、[confident]でハイトップのブランドメッセージで締める。毎回異なる表現で、以下を自然に織り交ぜること：会社名『ハイトップ』『ハイトップコーポレーション』、スローガン『マイ パッション イズ ワン コード』。定型文にせず、車や記事の内容に合わせて毎回変えること。【再確認】出力前に narrationText の文字数を数え、1500未満なら追加描写を入れて1500を超えるまで書くこと。）"
}
`.trim()
}

// ── Anthropic を呼んで GeneratedContent を返す共通関数 ──
async function generateLpContent(
  apiKey: string,
  basicInfo: CarBasicInfo,
  situation: Situation,
  colorTemplate: ColorTemplate,
): Promise<GeneratedContent> {
  const wikiContext = await fetchWikiContext(basicInfo.name)
  const userPrompt = buildLpUserPrompt(basicInfo, situation, colorTemplate)

  const client = new Anthropic({ apiKey })
  const message = await client.messages.create({
    model: 'claude-sonnet-4-6',
    max_tokens: 8192,
    system: LP_SYSTEM_PROMPT,
    messages: [{
      role: 'user',
      content: wikiContext
        ? `【このモデルの参考知識（Wikipedia）】\n${wikiContext}\n\n━━━━━━━━━━\n\n${userPrompt}`
        : userPrompt,
    }],
  })

  const text = message.content[0].type === 'text' ? message.content[0].text : ''
  const jsonMatch = text.match(/\{[\s\S]*\}/)
  if (!jsonMatch) throw new Error('JSON not found in Anthropic response')

  return JSON.parse(jsonMatch[0]) as GeneratedContent
}

// ── Wikipedia知識取得ヘルパー ──
async function fetchWikiContext(carName: string): Promise<string> {
  try {
    // 日本語Wikipediaで検索
    const searchUrl = `https://ja.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(carName)}&srlimit=1&format=json&origin=*`
    const searchRes = await fetch(searchUrl)
    const searchData = await searchRes.json() as { query?: { search?: Array<{ title: string }> } }
    const title = searchData.query?.search?.[0]?.title
    if (!title) throw new Error('not found')

    const extractUrl = `https://ja.wikipedia.org/w/api.php?action=query&prop=extracts&exintro=true&explaintext=true&titles=${encodeURIComponent(title)}&format=json&origin=*`
    const extractRes = await fetch(extractUrl)
    const extractData = await extractRes.json() as { query?: { pages?: Record<string, { extract?: string }> } }
    const pages = extractData.query?.pages ?? {}
    const extract = Object.values(pages)[0]?.extract ?? ''
    return extract.slice(0, 1200)
  } catch {
    return ''
  }
}

// ── TTS音声生成（ElevenLabs Eleven v3）──
app.post('/api/tts', requireStaff, async (c) => {
  const { text, slug } = await c.req.json<{ text: string; slug: string }>()
  if (!text || !slug) return c.json({ error: 'text and slug required' }, 400)
  if (typeof slug !== 'string' || !SLUG_PATTERN.test(slug)) {
    return c.json({ error: 'slug format: [a-z0-9-]+' }, 400)
  }
  if (typeof text !== 'string' || text.length > 5000) return c.json({ error: 'text too long' }, 400)
  if (!c.env.ELEVENLABS_API_KEY || !c.env.ELEVENLABS_VOICE_ID) {
    return c.json({ error: 'ElevenLabs not configured' }, 500)
  }

  try {
    const response = await fetch(
      `https://api.elevenlabs.io/v1/text-to-speech/${c.env.ELEVENLABS_VOICE_ID}`,
      {
        method: 'POST',
        headers: {
          'xi-api-key': c.env.ELEVENLABS_API_KEY,
          'Content-Type': 'application/json',
          'Accept': 'audio/mpeg',
        },
        body: JSON.stringify({
          text,
          model_id: 'eleven_v3',
          language_code: 'ja',
          voice_settings: { stability: 0.6, similarity_boost: 0.8, style: 0.4 },
        }),
      }
    )
    if (!response.ok) {
      const err = await response.text()
      console.error('ElevenLabs error:', err)
      return c.json({ error: `ElevenLabs API error: ${response.status}` }, 502)
    }

    const audioBuffer = await response.arrayBuffer()
    const key = `audio/${slug}.mp3`
    await c.env.IMAGES.put(key, audioBuffer, {
      httpMetadata: { contentType: 'audio/mpeg' },
    })

    const audioUrl = `https://hitoplp-api.hitopcorp.workers.dev/api/image/${key}`
    return c.json({ audioUrl })
  } catch (e) {
    console.error('TTS error:', e)
    return c.json({ error: 'TTS generation failed' }, 500)
  }
})

// ── AI記事生成（既存：Webアプリから利用、prebuilt prompt）──
app.post('/api/generate', requireStaff, async (c) => {
  const { prompt, carName } = await c.req.json<{ prompt: string; carName?: string }>()
  if (!prompt) return c.json({ error: 'prompt required' }, 400)
  if (typeof prompt !== 'string' || prompt.length > 30000) return c.json({ error: 'prompt too long' }, 400)
  if (carName !== undefined && (typeof carName !== 'string' || carName.length > 300)) {
    return c.json({ error: 'carName too long' }, 400)
  }

  const wikiContext = carName ? await fetchWikiContext(carName) : ''
  const client = new Anthropic({ apiKey: c.env.ANTHROPIC_API_KEY })

  try {
    const message = await client.messages.create({
      model: 'claude-sonnet-4-6',
      max_tokens: 8192,
      system: LP_SYSTEM_PROMPT,
      messages: [{
        role: 'user',
        content: wikiContext
          ? `【このモデルの参考知識（Wikipedia）】\n${wikiContext}\n\n━━━━━━━━━━\n\n${prompt}`
          : prompt,
      }],
    })

    const text = message.content[0].type === 'text' ? message.content[0].text : ''
    const jsonMatch = text.match(/\{[\s\S]*\}/)
    if (!jsonMatch) throw new Error('JSON not found in response')

    const parsed = JSON.parse(jsonMatch[0])
    return c.json(parsed)
  } catch (e) {
    console.error('Generation error:', e)
    return c.json({ error: 'AI generation failed' }, 500)
  }
})

// ── ElevenLabs TTS 共通ヘルパー（既存 /api/tts と同等処理）──
//    narrationText を音声化して R2 に保存し、フルURLを返す。
async function generateTtsAudio(
  env: Env,
  slug: string,
  text: string,
): Promise<string | null> {
  if (!env.ELEVENLABS_API_KEY || !env.ELEVENLABS_VOICE_ID) return null
  if (!text || text.trim().length === 0) return null

  const response = await fetch(
    `https://api.elevenlabs.io/v1/text-to-speech/${env.ELEVENLABS_VOICE_ID}`,
    {
      method: 'POST',
      headers: {
        'xi-api-key': env.ELEVENLABS_API_KEY,
        'Content-Type': 'application/json',
        'Accept': 'audio/mpeg',
      },
      body: JSON.stringify({
        text,
        model_id: 'eleven_v3',
        language_code: 'ja',
        voice_settings: { stability: 0.6, similarity_boost: 0.8, style: 0.4 },
      }),
    },
  )
  if (!response.ok) {
    console.error('ElevenLabs TTS failed:', response.status, await response.text())
    return null
  }
  const audioBuffer = await response.arrayBuffer()
  const key = `audio/${slug}.mp3`
  await env.IMAGES.put(key, audioBuffer, {
    httpMetadata: { contentType: 'audio/mpeg' },
  })
  return `https://hitoplp-api.hitopcorp.workers.dev/api/image/${key}`
}

// ── Admin API: 車種から英語車名 + シチュエーション + カラー を Haiku で判定 ──
//    `/lp-publish` スキルから呼出（スキル側に ANTHROPIC_API_KEY を持たせないため）
app.post('/api/admin/detect-metadata', requireAdmin, async (c) => {
  type DetectBody = {
    rawName: string
    year: number
    customContent?: string
  }
  let body: DetectBody
  try {
    body = await c.req.json<DetectBody>()
  } catch {
    return c.json({ error: 'invalid JSON body' }, 400)
  }
  if (!body.rawName) return c.json({ error: 'rawName required' }, 400)

  const client = new Anthropic({ apiKey: c.env.ANTHROPIC_API_KEY })
  const prompt = `HI-TOP CORPORATION の中古車LPを作る。次の車について **JSON のみ** で答えて。

入力:
- 車名（マスター記載・日英混在ありえる）: ${body.rawName}
- 年式: ${body.year}
- 特徴/カスタム内容:
${(body.customContent ?? '').slice(0, 1500)}

出力JSONフォーマット（前後に説明文不要、JSONのみ）:
{
  "name_en": "<英語LPタイトル：例 'HUMMER H1 ALPHA Final Edition' / 'Land Rover Defender 110 X-Dynamic HSE' / 'Porsche 911 Carrera S'。メーカー名+モデル名+グレードを公式英語表記で。括弧・カタカナ禁止>",
  "situation": "<次の中から1つ: city/coast/travel/night/speed/possession>",
  "colorTemplate": "<次の中から1つ: dark/warm/open>",
  "reason": "<選定理由 50字以内>"
}

参考:
- city = 都市スポーツ系 (AMG, M, GT-R等)
- coast = カブリオレ・オープンカー
- travel = SUV (レンジローバー, カイエン, GLS等)
- night = 重厚SUV/フラッグシップ (Gクラス, エスカレード, ウルス等)
- speed = ピュアスポーツ (911, コルベット, フェラーリ等)
- possession = ヴィンテージ・希少車 (H1, 旧車等)

カラーは situation との相性:
- dark: city/night/speed
- warm: possession (歴史・素材感)
- open: coast/travel (明るさ)
`

  try {
    const msg = await client.messages.create({
      model: 'claude-haiku-4-5-20251001',
      max_tokens: 400,
      messages: [{ role: 'user', content: prompt }],
    })
    const text = msg.content[0].type === 'text' ? msg.content[0].text : ''
    const m = text.match(/\{[\s\S]*\}/)
    if (!m) return c.json({ error: 'AI parse failed' }, 502)
    return c.json(JSON.parse(m[0]))
  } catch (e: any) {
    console.error('detect-metadata error:', e)
    return c.json({ error: 'detection failed', detail: String(e?.message ?? e) }, 500)
  }
})

// ── Admin API: 車両LPの自動生成（外部スキル `/lp-publish` 用エンドポイント）──
//    入力: vehicleId, slug, basicInfo, situation, colorTemplate, photos (配列)
//    動作:
//      1. Anthropic で LEON 文体 content 生成（narrationText含む）
//      2. ElevenLabs で TTS 音声生成 → R2 配置 → audioUrl
//      3. lp-generator.ts で HTML 生成（audioUrl 埋込み）
//      4. R2 に `lp/{slug}.html` として配置
//      5. **draft 扱い**: `lp/index.json` には追加しない → ギャラリー (/) に出ない
//    返却: { slug, previewUrl, audioUrl, generatedContent, ... }
//    Firestore 書込は呼出側スキルの責務（admin ダッシュボード表示はそちらで担保）
//    認証: X-Admin-API-Key ヘッダ必須
app.post('/api/admin/lp/create', requireAdmin, async (c) => {
  type AdminLpCreateBody = {
    vehicleId: string
    slug: string
    basicInfo: CarBasicInfo
    situation?: Situation
    colorTemplate?: ColorTemplate
    photos: CarPhoto[]
    detailPhotoUrls?: [string, string, string, string]
    overrideContent?: GeneratedContent  // 既に生成済みの content を再利用したい場合
    skipTts?: boolean                   // TTS をスキップしたい場合（テスト用）
  }

  let body: AdminLpCreateBody
  try {
    body = await c.req.json<AdminLpCreateBody>()
  } catch {
    return c.json({ error: 'invalid JSON body' }, 400)
  }

  // 入力バリデーション
  if (!body.vehicleId) return c.json({ error: 'vehicleId required' }, 400)
  if (!body.slug || !/^[a-z0-9-]+$/.test(body.slug)) {
    return c.json({ error: 'slug required, format: [a-z0-9-]+' }, 400)
  }
  if (!body.basicInfo?.name) return c.json({ error: 'basicInfo.name required' }, 400)
  if (!body.photos || body.photos.length === 0) {
    return c.json({ error: 'photos required (at least 1)' }, 400)
  }

  const situation: Situation = body.situation ?? 'possession'
  const colorTemplate: ColorTemplate =
    body.colorTemplate ?? SITUATION_DEFAULT_COLOR[situation]

  try {
    // 1. content 生成（既存ある場合はスキップ）
    const content =
      body.overrideContent ??
      (await generateLpContent(c.env.ANTHROPIC_API_KEY, body.basicInfo, situation, colorTemplate))

    // 2. TTS 音声生成（narrationText があれば）
    let audioUrl: string | null = null
    if (!body.skipTts && content.narrationText) {
      audioUrl = await generateTtsAudio(c.env, body.slug, content.narrationText)
    }

    // 3. Vehicle オブジェクトを構築
    const now = new Date()
    const vehicle: Vehicle = {
      id: body.vehicleId,
      slug: body.slug,
      basicInfo: body.basicInfo,
      situation,
      colorTemplate,
      photos: body.photos,
      generatedContent: content,
      detailPhotoUrls: body.detailPhotoUrls,
      audioUrl: audioUrl ?? undefined,
      status: 'draft',
      createdAt: now,
      updatedAt: now,
    }

    // 4. HTML 生成（audioUrl 埋込み）
    const html = generateLpHtml(vehicle, content, false)

    // 5. R2 にdraft として配置
    await c.env.IMAGES.put(`lp/${body.slug}.html`, html, {
      httpMetadata: { contentType: 'text/html; charset=utf-8' },
    })

    // 6. 結果返却
    return c.json({
      slug: body.slug,
      vehicleId: body.vehicleId,
      // 下書きは hi-top.net/stock/ では出さない（在庫一覧に載った車だけ）ので、確認は Worker のアドレスで開く
      previewUrl: `https://hitoplp-api.hitopcorp.workers.dev/${body.slug}`,
      status: 'draft',
      situation,
      colorTemplate,
      audioUrl,
      generatedContent: content,
    })
  } catch (e: any) {
    console.error('Admin LP create error:', e)
    return c.json({ error: 'LP creation failed', detail: String(e?.message ?? e) }, 500)
  }
})

export default app

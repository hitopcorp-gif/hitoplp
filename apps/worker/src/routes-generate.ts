import { Hono } from 'hono'
import Anthropic from '@anthropic-ai/sdk'
import { generateLpHtml } from './lp-generator'
import { requireAdmin, requireStaff } from './auth'
import { requireWritesOn } from './flags'
import { fetchWikiContext, generateLpContent, LP_SYSTEM_PROMPT } from './lp-prompt'
import { readListing } from './listing'
import { isPublishableAudio, saveAudio, synthesize } from './audio'
import { JsonUnreadableError } from './r2-json'
import { SITUATION_DEFAULT_COLOR } from './types'
import { SITE } from './site'
import { nowMs, type AppEnv } from './env'
import type { Vehicle, CarBasicInfo, CarPhoto, ColorTemplate, GeneratedContent, Situation } from './types'

// ── AI 生成・取り込み・自動生成（/lp-publish）の窓口 ──
export const generateRoutes = new Hono<AppEnv>()

// ── カーセンサー等URLから車両情報スクレイプ ──
generateRoutes.post('/api/scrape', requireStaff, async (c) => {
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
    console.error('scrape fetch failed:', String(e))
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

// ── AI記事生成（既存：Webアプリから利用、prebuilt prompt）──
generateRoutes.post('/api/generate', requireStaff, async (c) => {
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

// ── Admin API: 車種から英語車名 + シチュエーション + カラー を Haiku で判定 ──
//    `/lp-publish` スキルから呼出（スキル側に ANTHROPIC_API_KEY を持たせないため）
generateRoutes.post('/api/admin/detect-metadata', requireAdmin, async (c) => {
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
  } catch (e) {
    console.error('detect-metadata error:', e)
    return c.json({ error: 'detection failed', detail: e instanceof Error ? e.message : String(e) }, 500)
  }
})

// ── Admin API: 車両LPの自動生成（外部スキル `/lp-publish` 用）──
//    下書きとして本文を新しい名前 lp/{slug}/0-{乱数}.html に置く（一覧には載せない＝配信されない）。
//    そのスラッグの行が別の車（vehicleId）なら 409。確認は管理画面の車両ページで行う。
generateRoutes.post('/api/admin/lp/create', requireWritesOn, requireAdmin, async (c) => {
  type AdminLpCreateBody = {
    vehicleId: string
    slug: string
    basicInfo: CarBasicInfo
    situation?: Situation
    colorTemplate?: ColorTemplate
    photos: CarPhoto[]
    detailPhotoUrls?: [string, string, string, string]
    overrideContent?: GeneratedContent
    skipTts?: boolean
  }
  let body: AdminLpCreateBody
  try {
    body = await c.req.json<AdminLpCreateBody>()
  } catch {
    return c.json({ error: 'invalid JSON body' }, 400)
  }
  if (!body.vehicleId || typeof body.vehicleId !== 'string' || body.vehicleId.length > 128) return c.json({ error: 'vehicleId required' }, 400)
  if (!body.slug || !/^[a-z0-9-]{1,200}$/.test(body.slug)) return c.json({ error: 'slug required, format: [a-z0-9-]+' }, 400)
  if (!body.basicInfo?.name) return c.json({ error: 'basicInfo.name required' }, 400)
  if (!body.photos || body.photos.length === 0) return c.json({ error: 'photos required (at least 1)' }, 400)

  try {
    const row = (await readListing(c.env.IMAGES)).doc.rows.find((r) => r.slug === body.slug)
    if (row && row.vehicleId !== body.vehicleId) return c.json({ error: 'このURLは別の車が使っています。' }, 409)
  } catch (e) {
    // 一覧がまだ無い（移行前）時だけ先へ進む。壊れて読めない時は止める
    if (!(e instanceof JsonUnreadableError) || !e.message.includes('がありません')) {
      return c.json({ error: '一覧を読めません。少し時間をおいてやり直してください。' }, 503)
    }
  }

  const situation: Situation = body.situation ?? 'possession'
  const colorTemplate: ColorTemplate = body.colorTemplate ?? SITUATION_DEFAULT_COLOR[situation]
  try {
    // 新しく作った文章は価格を渡さずに作ったもの（SNS の投稿文をそのままコピーしてよい）
    const content = body.overrideContent
      ?? { ...(await generateLpContent(c.env.ANTHROPIC_API_KEY, body.basicInfo, situation, colorTemplate)), snsPriceFree: true }

    let audioUrl: string | null = null
    let audioKey: string | null = null
    if (!body.skipTts && content.narrationText) {
      const audio = await synthesize(c.env, content.narrationText)
      if (audio) {
        const saved = await saveAudio(c.env, body.slug, 'lp', content.narrationText, audio, nowMs())
        audioKey = saved.audioKey
        audioUrl = `${SITE.apiOrigin}/api/admin/audio/${saved.audioKey}` // 試聴は担当者用の窓口（公開側は一覧の audioKey で配る）
        if (!(await isPublishableAudio(c.env.IMAGES, body.slug, saved.audioKey))) audioKey = null
      }
    }

    const now = new Date(nowMs()) // 時刻の値として使う（表示はしない）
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
    const html = generateLpHtml(vehicle, content, false)
    const htmlKey = `lp/${body.slug}/0-${Math.random().toString(36).slice(2, 12).padEnd(4, '0')}.html`
    await c.env.IMAGES.put(htmlKey, html, { httpMetadata: { contentType: 'text/html; charset=utf-8' } })

    return c.json({
      slug: body.slug,
      vehicleId: body.vehicleId,
      // 下書きは公開ページでは 404。確認は管理画面の車両ページで（プレビューと「ブラウザで開く」）
      previewUrl: `${SITE.adminOrigin}/vehicle/${encodeURIComponent(body.vehicleId)}`,
      adminUrl: `${SITE.adminOrigin}/vehicle/${encodeURIComponent(body.vehicleId)}`,
      status: 'draft',
      situation,
      colorTemplate,
      audioUrl,
      audioKey,
      draftHtmlKey: htmlKey,
      generatedContent: content,
    })
  } catch (e) {
    console.error('Admin LP create error:', e)
    return c.json({ error: 'LP creation failed', detail: e instanceof Error ? e.message : String(e) }, 500)
  }
})

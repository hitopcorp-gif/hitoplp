import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { requireStaff } from './auth'
import { requireWritesOn } from './flags'
import { normalizeContentType, storedContentType, uploadRuleFor } from './upload-policy'
import { checkFal, FalError, isFalKind, isFalRequestId, isOwnImageUrl, submitFal } from './fal'
import { adminRoutes } from './routes-admin'
import { generateRoutes } from './routes-generate'
import { publicRoutes } from './routes-public'
import { SITE } from './site'
import type { AppEnv } from './env'

const app = new Hono<AppEnv>()

app.use('*', async (c, next) => {
  return cors({ origin: '*', allowMethods: ['POST', 'GET', 'PUT', 'DELETE', 'OPTIONS'] })(c, next)
})

app.get('/health', (c) => c.json({ ok: true }))

// ── アップロード（直接 R2 へ）──
//    認証必須。書けるキーの形・種類・大きさは upload-policy.ts の一覧だけ。ADMIN_WRITES=off の時は 503。
app.put('/api/upload/:key{.+}', requireWritesOn, requireStaff, async (c) => {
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

  const onlyIf = rule.createOnly ? new Headers({ 'If-None-Match': '*' }) : undefined
  const written = await c.env.IMAGES.put(key, body, { httpMetadata: { contentType: storeAs }, ...(onlyIf ? { onlyIf } : {}) })
  if (!written) return c.json({ error: 'この名前の本文はもうあります。画面を読み直して、もう一度お試しください。' }, 409)
  return c.json({ key, url: `/api/image/${key}` })
})

// ── fal.ai の生成（SNS用の縦長画像・リール動画）──
//    POST で依頼を出し、GET で終わるまで様子を聞く（動画は5〜10分かかるので、1回の通信で待たない）。
function falFailure(e: unknown): { error: string; status: 502 | 500 } {
  const error = e instanceof Error ? e.message : String(e)
  console.error('fal.ai error:', error)
  return { error, status: e instanceof FalError ? 502 : 500 }
}

app.post('/api/fal/:kind', requireWritesOn, requireStaff, async (c) => {
  const kind = c.req.param('kind')
  if (!isFalKind(kind)) return c.notFound()
  if (!c.env.FAL_KEY) return c.json({ error: 'fal.ai の鍵（FAL_KEY）が Worker に設定されていません' }, 500)
  let body: { imageUrl?: unknown }
  try {
    body = await c.req.json()
  } catch {
    return c.json({ error: 'invalid JSON body' }, 400)
  }
  const origins = [SITE.apiOrigin, new URL(c.req.url).origin]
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

// 管理側・生成の窓口を先に、公開側（最後に旧 /{slug} を持つ）を後に登録する
app.route('/', adminRoutes)
app.route('/', generateRoutes)
app.route('/', publicRoutes)

export default app

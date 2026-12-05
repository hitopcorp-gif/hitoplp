import { createMiddleware } from 'hono/factory'

// ── 切り替えの設定値（正は wrangler.toml の [vars] だけ。Cloudflare の管理画面では変えない）──
//   SITE_LINKS   … off（既定）: 在庫ページに /service/・/stock/american/・/stock/vintage/ へのリンクと
//                  引数つきの問い合わせボタンを出さない。on: 出す＋workers.dev の旧URLを hi-top.net へ301。
//   ADMIN_WRITES … on（既定）/ off: 書き込みの道を全部 503 で断る（切替の間の停止スイッチ）。
//   SERVE_MODE   … full（既定）/ minimal: 見た目・ヘッダー・カテゴリ・相談ボタン・リンクの書き換えを止め、
//                  価格を伏せる・公開JSONを絞る・売約の表示だけを残す（戻し方で使う）。

export type FlagBindings = {
  SITE_LINKS?: string
  ADMIN_WRITES?: string
  SERVE_MODE?: string
  VINTAGE_MAX_YEAR?: string
}

export type Flags = {
  siteLinks: boolean
  adminWrites: boolean
  serveMode: 'full' | 'minimal'
  vintageMaxYear: number
}

// 書き間違い（空・大文字・余計な空白）でも安全側に倒す:
// SITE_LINKS は "on" の時だけ on、ADMIN_WRITES は "off" の時だけ止める、SERVE_MODE は "minimal" の時だけ minimal
export function readFlags(env: FlagBindings): Flags {
  const norm = (v: string | undefined) => (v ?? '').trim().toLowerCase()
  const year = Number.parseInt(norm(env.VINTAGE_MAX_YEAR), 10)
  return {
    siteLinks: norm(env.SITE_LINKS) === 'on',
    adminWrites: norm(env.ADMIN_WRITES) !== 'off',
    serveMode: norm(env.SERVE_MODE) === 'minimal' ? 'minimal' : 'full',
    vintageMaxYear: Number.isInteger(year) && year > 1900 && year < 2100 ? year : 1989,
  }
}

export const WRITES_STOPPED_MESSAGE = 'ただいま更新を止めています。少し時間をおいてから、もう一度お試しください。'

// 書き込みの道の先頭に置く。ADMIN_WRITES=off の時は認証より前に 503 で断る（R2 に何も書かない）
export const requireWritesOn = createMiddleware<{ Bindings: FlagBindings }>(async (c, next) => {
  if (!readFlags(c.env).adminWrites) {
    return c.json({ error: WRITES_STOPPED_MESSAGE }, 503, { 'Retry-After': '600' })
  }
  await next()
})

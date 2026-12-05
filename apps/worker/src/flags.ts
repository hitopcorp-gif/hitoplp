import { createMiddleware } from 'hono/factory'

// ── 切り替えの設定値（正は wrangler.toml の [vars] だけ。Cloudflare の管理画面では変えない）──
//   SITE_LINKS   … off（既定）: 在庫ページに /service/・/stock/american/・/stock/vintage/ へのリンクと
//                  引数つきの問い合わせボタンを出さない。on: 出す＋workers.dev の旧URLを hi-top.net へ301。
//   ADMIN_WRITES … on（既定）/ off: 書き込みの道を全部 503 で断る（切替の間の停止スイッチ）。
//   SERVE_MODE   … full（既定）/ minimal: 見た目・ヘッダー・カテゴリ・相談ボタン・リンクの書き換えを止め、
//                  価格を伏せる・公開JSONを絞る・売約の表示だけを残す（戻し方で使う）。
//   MONTHLY_FEES … off（既定）: 「当月登録」の支払総額は月が替わっても同じ額で続く（月割りの費用を総額に含めない）。
//                  on: 月割りの費用（自動車税の未経過分）を総額に含め、翌月の総額を配信時に計算して切り替える。
//                  計算の元（自動車税の年額）が無い車は「価格はお問い合わせください」。どちらにするかは社長が決める（§6-1）。

export type FlagBindings = {
  SITE_LINKS?: string
  ADMIN_WRITES?: string
  SERVE_MODE?: string
  VINTAGE_MAX_YEAR?: string
  MONTHLY_FEES?: string
}

export type Flags = {
  siteLinks: boolean
  adminWrites: boolean
  serveMode: 'full' | 'minimal'
  vintageMaxYear: number
  monthlyFees: boolean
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
    monthlyFees: norm(env.MONTHLY_FEES) === 'on',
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

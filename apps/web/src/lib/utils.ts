import { type ClassValue, clsx } from 'clsx'
import { twMerge } from 'tailwind-merge'

// LPの公開アドレス（hi-top.net の在庫ページ）。中身は Worker が配り、hi-top.net 側（FIWサーバー）が取り次いで見せる。
export const LP_PUBLIC_BASE = 'https://hi-top.net/stock'
export const LP_PUBLIC_LABEL = 'hi-top.net/stock'
// hi-top.net に出るのは在庫一覧に載った車（公開中・SOLD）だけ。下書きの確認は Worker のアドレスで開く。
export const LP_DRAFT_BASE = 'https://hitoplp-api.hitopcorp.workers.dev'
export const LP_DRAFT_LABEL = 'hitoplp-api.hitopcorp.workers.dev'

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

// スラッグ（B7）: 両端のハイフンを除き、先頭は必ず英数字。英字以外の語が落ちた時（「レンジローバー SE 4WD」→「se-4wd」）は
// 年式を前に付ける。末尾の符号は今どおり（同じ車名・年式の別の車が同じスラッグにならない）
export function slugify(text: string, year?: number, suffix: string = Date.now().toString(36)): string {
  const words = text.trim().split(/\s+/).filter(Boolean)
  const kept = words
    .map((w) => w.toLowerCase().replace(/[^a-z0-9-]/g, ''))
    .filter((w) => w.replace(/-/g, '') !== '')
  const droppedNonAscii = words.some((w) => /[^ -~]/.test(w))
  let base = kept.join('-').replace(/-+/g, '-').replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '')
  if (year && (droppedNonAscii || base === '')) base = base ? `${year}-${base}` : String(year)
  if (!base) base = 'car'
  return `${base}-${suffix}`
}

export function formatPrice(price: string, isAsk: boolean): string {
  if (isAsk) return 'ASK'
  return price
}

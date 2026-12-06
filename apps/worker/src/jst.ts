// 日本時間（UTC+9。夏時間なし）の年月日。Date の地方時刻には頼らない
const JST_OFFSET_MS = 9 * 60 * 60 * 1000

export function jstParts(nowMs: number): { year: number; month: number; day: number } {
  const d = new Date(nowMs + JST_OFFSET_MS) // UTC の値を日本時間に寄せてから UTC の読み出しで取る
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() }
}

export function isoFromMs(ms: number): string {
  return new Date(ms).toISOString() // UTC（Z 付き）で残す
}

export function jstDate(ms: number): string {
  const p = jstParts(ms)
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`
}

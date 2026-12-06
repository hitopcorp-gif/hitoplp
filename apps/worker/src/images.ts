// ── 一覧の画像を 640px 版に（B5）──
// 派生名は {base}.webp → {base}_640.webp／{base}_1280.webp（apps/web/src/lib/upload.ts）。
// R2 の head で実在を確かめた版だけを使い、無ければ今の URL。結果は Worker のメモリに10分だけ覚える。

const TTL_MS = 10 * 60 * 1000
const cache = new Map<string, { exists: boolean; at: number }>()
const IMAGE_PREFIX = 'https://hitoplp-api.hitopcorp.workers.dev/api/image/'

export function resetImageCacheForTest(): void {
  cache.clear()
}

async function exists(bucket: R2Bucket, key: string, nowMs: number): Promise<boolean> {
  const hit = cache.get(key)
  if (hit && nowMs - hit.at < TTL_MS) return hit.exists
  let found = false
  try {
    found = (await bucket.head(key)) !== null
  } catch (e) {
    console.error('image head failed:', key, String(e))
    return false // 覚えない（次に確かめ直す）
  }
  cache.set(key, { exists: found, at: nowMs })
  return found
}

export async function listImage(bucket: R2Bucket, heroUrl: string, nowMs: number): Promise<{ src: string; srcset: string }> {
  if (!heroUrl.startsWith(IMAGE_PREFIX)) return { src: heroUrl, srcset: '' }
  const key = heroUrl.slice(IMAGE_PREFIX.length)
  const m = /^(.+?)\.webp$/.exec(key)
  if (!m || /_\d{2,5}$/.test(m[1])) return { src: heroUrl, srcset: '' }
  const [has640, has1280] = await Promise.all([
    exists(bucket, `${m[1]}_640.webp`, nowMs),
    exists(bucket, `${m[1]}_1280.webp`, nowMs),
  ])
  if (!has640) return has1280 ? { src: `${IMAGE_PREFIX}${m[1]}_1280.webp`, srcset: '' } : { src: heroUrl, srcset: '' }
  const src = `${IMAGE_PREFIX}${m[1]}_640.webp`
  const srcset = [`${src} 640w`, ...(has1280 ? [`${IMAGE_PREFIX}${m[1]}_1280.webp 1280w`] : [])].join(', ')
  return { src, srcset }
}

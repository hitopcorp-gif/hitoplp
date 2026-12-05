import { afterEach, describe, expect, it, vi } from 'vitest'
import { checkFal, FalError, isOwnImageUrl, submitFal } from '../fal'

const ID = '0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0'
const OWN = ['https://hitoplp-api.hitopcorp.workers.dev']

function stubFetch(handler: (url: string, init?: RequestInit) => Response) {
  const calls: Array<{ url: string; init?: RequestInit }> = []
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    calls.push({ url, init })
    return handler(url, init)
  }))
  return calls
}

afterEach(() => vi.unstubAllGlobals())

describe('元の画像は自分の Worker の画像だけ', () => {
  it('自分の /api/image/ は通す', () => {
    expect(isOwnImageUrl('https://hitoplp-api.hitopcorp.workers.dev/api/image/v-1-a.webp', OWN)).toBe(true)
  })
  it('よその画像・別の道・http・文字以外は断る', () => {
    expect(isOwnImageUrl('https://evil.example/api/image/a.webp', OWN)).toBe(false)
    expect(isOwnImageUrl('https://hitoplp-api.hitopcorp.workers.dev/api/generate', OWN)).toBe(false)
    expect(isOwnImageUrl('http://hitoplp-api.hitopcorp.workers.dev/api/image/a.webp', OWN)).toBe(false)
    expect(isOwnImageUrl(123, OWN)).toBe(false)
    expect(isOwnImageUrl('not a url', OWN)).toBe(false)
  })
})

describe('fal.ai への依頼', () => {
  it('縦長画像: 決まったモデルへ鍵つきで出し、受付番号を返す', async () => {
    const calls = stubFetch(() => Response.json({ request_id: ID }))
    await expect(submitFal('k-123', 'vertical', 'https://x/api/image/a.webp')).resolves.toBe(ID)
    expect(calls[0].url).toBe('https://queue.fal.run/fal-ai/nano-banana-pro/edit')
    expect(new Headers(calls[0].init?.headers).get('Authorization')).toBe('Key k-123')
    const body = JSON.parse(String(calls[0].init?.body))
    expect(body.image_urls).toEqual(['https://x/api/image/a.webp'])
    expect(body.aspect_ratio).toBe('9:16')
  })

  it('鍵が無効などで断られたら、fal.ai の返事の中身ごとエラーにする', async () => {
    stubFetch(() => new Response('{"detail":"No user found for Key ID and Secret"}', { status: 401 }))
    const err = await submitFal('old', 'reel', 'https://x/api/image/v.jpg').catch((e) => e)
    expect(err).toBeInstanceOf(FalError)
    expect(err.message).toContain('401')
    expect(err.message).toContain('No user found')
  })
})

describe('fal.ai の様子聞き', () => {
  it('まだなら状態だけ返す', async () => {
    stubFetch(() => Response.json({ status: 'IN_QUEUE', queue_position: 3 }))
    await expect(checkFal('k', 'reel', ID)).resolves.toEqual({ status: 'IN_QUEUE', queuePosition: 3 })
  })

  it('終わったら結果を取りに行き、動画の URL を返す（状態・結果は末尾の枝を除いた名前で聞く）', async () => {
    const calls = stubFetch((url) => url.endsWith('/status')
      ? Response.json({ status: 'COMPLETED' })
      : Response.json({ video: { url: 'https://fal.media/r.mp4' } }))
    await expect(checkFal('k', 'reel', ID)).resolves.toEqual({ status: 'COMPLETED', url: 'https://fal.media/r.mp4' })
    expect(calls.map((c) => c.url)).toEqual([
      `https://queue.fal.run/fal-ai/kling-video/requests/${ID}/status`,
      `https://queue.fal.run/fal-ai/kling-video/requests/${ID}`,
    ])
  })

  it('生成に失敗していたら、結果取りのエラーの中身を返す', async () => {
    stubFetch((url) => url.endsWith('/status')
      ? Response.json({ status: 'COMPLETED' })
      : new Response('{"detail":[{"msg":"Failed to download the file"}]}', { status: 422 }))
    const err = await checkFal('k', 'vertical', ID).catch((e) => e)
    expect(err).toBeInstanceOf(FalError)
    expect(err.message).toContain('Failed to download')
  })
})

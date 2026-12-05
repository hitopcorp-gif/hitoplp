import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Worker 経由の fal.ai 生成と Worker への保存を偽物にして、「生成は済んだが保存だけ失敗した」時の動きを見る
const uploadObject = vi.fn()
const apiFetch = vi.fn()
vi.mock('./api', () => ({ uploadObject, apiFetch }))

// subscribe(): 1回の生成（依頼 → 様子聞き1回で完了）。返す出力は mockResolvedValue で決める
const subscribe = vi.fn()
const REQ = '0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0'

function falWorker() {
  apiFetch.mockImplementation(async (path: string, init?: RequestInit) => {
    if (init?.method === 'POST') return Response.json({ requestId: REQ })
    const out = await subscribe(path)
    const url = out?.data?.images?.[0]?.url ?? out?.data?.video?.url
    return Response.json({ status: 'COMPLETED', url })
  })
}

async function loadReel() {
  vi.resetModules()
  return import('./reel')
}

describe('リール生成の保存失敗からのやり直し', () => {
  beforeEach(() => {
    subscribe.mockReset()
    uploadObject.mockReset()
    apiFetch.mockReset()
    falWorker()
    vi.stubGlobal('setTimeout', (fn: () => void) => { fn(); return 0 })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array([1, 2, 3]))))
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  it('縦長画像: 保存だけ失敗したら、やり直しでは生成し直さず保存から', async () => {
    const reel = await loadReel()
    subscribe.mockResolvedValue({ data: { images: [{ url: 'https://fal.example/v.png' }] } })
    uploadObject
      .mockRejectedValueOnce(new Error('アップロード失敗: 503'))
      .mockResolvedValueOnce({ key: 'sns/vertical/car.jpg', url: 'https://api/sns/vertical/car.jpg' })

    await expect(reel.generateVerticalImage('https://api/hero.webp', 'car')).rejects.toThrow('503')
    await expect(reel.generateVerticalImage('https://api/hero.webp', 'car')).resolves.toBe('https://api/sns/vertical/car.jpg')
    expect(subscribe).toHaveBeenCalledTimes(1)
    expect(uploadObject).toHaveBeenCalledTimes(2)
  })

  it('リール動画: 保存だけ失敗したら、やり直しでは生成し直さず保存から。保存できたら次は生成する', async () => {
    const reel = await loadReel()
    subscribe.mockResolvedValue({ data: { video: { url: 'https://fal.example/r.mp4' } } })
    uploadObject
      .mockRejectedValueOnce(new Error('アップロード失敗: 401'))
      .mockResolvedValue({ key: 'sns/reel/car.mp4', url: 'https://api/sns/reel/car.mp4' })

    await expect(reel.generateReelVideo('https://api/v.jpg', 'car')).rejects.toThrow('401')
    await reel.generateReelVideo('https://api/v.jpg', 'car')
    expect(subscribe).toHaveBeenCalledTimes(1)
    // 保存が済んだ後の「もう一度」は新しく生成する
    await reel.generateReelVideo('https://api/v.jpg', 'car')
    expect(subscribe).toHaveBeenCalledTimes(2)
  })

  it('作り直しを選んだら、保存できていない成果物も使わずに生成し直す', async () => {
    const reel = await loadReel()
    subscribe.mockResolvedValue({ data: { images: [{ url: 'https://fal.example/v.png' }] } })
    uploadObject.mockRejectedValueOnce(new Error('アップロード失敗: 503')).mockResolvedValue({ key: 'k', url: 'u' })

    await expect(reel.generateVerticalImage('https://api/hero.webp', 'car')).rejects.toThrow()
    reel.forgetUnsavedReelOutputs('car')
    await reel.generateVerticalImage('https://api/hero.webp', 'car')
    expect(subscribe).toHaveBeenCalledTimes(2)
  })
})

describe('Worker 経由の fal.ai 生成', () => {
  beforeEach(() => {
    apiFetch.mockReset()
    vi.stubGlobal('setTimeout', (fn: () => void) => { fn(); return 0 })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('終わるまで様子を聞き、出力の URL を返す。鍵は画面から送らない', async () => {
    const reel = await loadReel()
    const states = [{ status: 'IN_QUEUE', queuePosition: 2 }, { status: 'IN_PROGRESS' }, { status: 'COMPLETED', url: 'https://fal.media/v.png' }]
    apiFetch.mockImplementation(async (_path: string, init?: RequestInit) =>
      init?.method === 'POST' ? Response.json({ requestId: REQ }) : Response.json(states.shift()))
    await expect(reel.runFal('vertical', 'https://api/api/image/hero.webp')).resolves.toBe('https://fal.media/v.png')
    expect(apiFetch.mock.calls[0][0]).toBe('/api/fal/vertical')
    expect(JSON.parse(String(apiFetch.mock.calls[0][1].body))).toEqual({ imageUrl: 'https://api/api/image/hero.webp' })
    expect(apiFetch.mock.calls[1][0]).toBe(`/api/fal/vertical/${REQ}`)
    expect(apiFetch).toHaveBeenCalledTimes(4)
  })

  it('fal.ai に断られたら、その理由を画面のエラーに出す', async () => {
    const reel = await loadReel()
    apiFetch.mockResolvedValue(Response.json({ error: 'fal.ai 401: No user found for Key ID and Secret' }, { status: 502 }))
    await expect(reel.runFal('reel', 'https://api/api/image/v.jpg')).rejects.toThrow('No user found for Key ID and Secret')
  })
})

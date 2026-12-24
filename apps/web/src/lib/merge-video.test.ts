import { afterEach, expect, it, vi } from 'vitest'
import { mergeVideoAudio } from './merge-video'

const exec = vi.fn(async () => 0)
vi.mock('@ffmpeg/ffmpeg', () => ({
  FFmpeg: class {
    loaded = true
    load = vi.fn()
    writeFile = vi.fn()
    exec = exec
    readFile = async () => new Uint8Array([1])
    deleteFile = vi.fn()
  },
}))
vi.mock('@ffmpeg/util', () => ({ toBlobURL: async () => 'blob:core' }))

afterEach(() => vi.unstubAllGlobals())

function setup(sample = 0) {
  vi.stubGlobal('window', { location: { href: 'https://example.org/' } })
  vi.stubGlobal('OfflineAudioContext', class {
    async decodeAudioData() { return { getChannelData: () => new Float32Array([sample]) } }
  })
  const request = vi.fn(async (url: URL) => new Response(url.href))
  vi.stubGlobal('fetch', request)
  return request
}

it('preserves blob URLs and existing video query parameters', async () => {
  const request = setup()
  const audio = 'blob:https://example.org/123'
  await mergeVideoAudio('/video?version=2', audio)
  expect(request.mock.calls[0][0].searchParams.get('version')).toBe('2')
  expect(request.mock.calls[0][0].searchParams.has('t')).toBe(true)
  expect(request.mock.calls[1][0].href).toBe(audio)
  expect(exec).toHaveBeenCalledWith(expect.arrayContaining(['1:a:0', 'apad', '-shortest']))
})

it('rejects silent video without separate narration', async () => {
  setup()
  await expect(mergeVideoAudio('/video', '')).rejects.toThrow('音声を確認できません')
})

it('keeps original video with embedded sound', async () => {
  setup(0.5)
  expect(await (await mergeVideoAudio('/video', '')).text()).toContain('/video?t=')
})

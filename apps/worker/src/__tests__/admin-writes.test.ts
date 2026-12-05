import { describe, expect, it } from 'vitest'
import app from '../index'
import { ALLOWED_UID, FakeR2Bucket, PROJECT_ID } from './helpers'

// 切替の間の停止スイッチ（ADMIN_WRITES=off）は書き込み・生成の道を 503 で断り、配信と読み取りは止めない
const env = (bucket: FakeR2Bucket, writes: string) => ({
  ANTHROPIC_API_KEY: 'unused', ELEVENLABS_API_KEY: '', ELEVENLABS_VOICE_ID: '', ADMIN_API_KEY: 'k', ALLOWED_ORIGIN: '*',
  FIREBASE_PROJECT_ID: PROJECT_ID, ALLOWED_UIDS: ALLOWED_UID, ADMIN_WRITES: writes, IMAGES: bucket.asR2(),
})

describe('ADMIN_WRITES 停止スイッチ', () => {
  const writes: Array<[string, string]> = [
    ['PUT', '/api/upload/lp/some-car.html'], ['POST', '/api/lp-index'], ['POST', '/api/tts'],
    ['POST', '/api/fal/vertical'], ['POST', '/api/admin/lp/create'],
  ]
  for (const [method, path] of writes) {
    it(`off の時 ${method} ${path} は 503 で何も書かない`, async () => {
      const bucket = new FakeR2Bucket()
      const res = await app.request(path, { method, body: '{}' }, env(bucket, 'off'))
      expect(res.status).toBe(503)
      expect(bucket.objects.size).toBe(0)
    })
    it(`on の時 ${method} ${path} は止めない（認証で 401）`, async () => {
      const res = await app.request(path, { method, body: '{}' }, env(new FakeR2Bucket(), 'on'))
      expect(res.status).not.toBe(503)
    })
  }
  it('off でも読み取り（health・LP 配信）は止めない', async () => {
    const res = await app.request('/health', {}, env(new FakeR2Bucket(), 'off'))
    expect(res.status).toBe(200)
  })
})

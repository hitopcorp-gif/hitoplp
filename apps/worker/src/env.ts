import type { AuthBindings } from './auth'
import type { FlagBindings } from './flags'

export type Env = AuthBindings & FlagBindings & {
  ANTHROPIC_API_KEY: string
  ELEVENLABS_API_KEY: string
  ELEVENLABS_VOICE_ID: string
  FAL_KEY: string             // secret（fal.ai の鍵。管理画面には置かない）
  ADMIN_API_KEY: string
  ALLOWED_ORIGIN: string
  FIREBASE_PROJECT_ID: string // wrangler.toml [vars]
  ALLOWED_UIDS: string        // wrangler.toml [vars]（管理画面に入れる Firebase UID をカンマ区切り）
  REWRITE_RELEASED_AT?: string // wrangler.toml [vars]（配信時の書き換えを変えた日。sitemap の lastmod の下限）
  IMAGES: R2Bucket
}

export type AppEnv = { Bindings: Env }

// 時計（試験で差し替える）
let clock: () => number = () => Date.now()
export const nowMs = () => clock()
export function setClockForTest(fn: (() => number) | null): void {
  clock = fn ?? (() => Date.now())
}

import { useEffect, useState } from 'react'
import { adminAudioBlobUrl } from '@/lib/stock-api'

// 試聴はログインが要る窓口から読む（公開側の住所は使わない）
export function useAdminAudio(url: string | undefined): string {
  const [src, setSrc] = useState('')
  useEffect(() => {
    if (!url) { setSrc(''); return }
    let revoked = false
    let made = ''
    adminAudioBlobUrl(url).then((u) => {
      if (revoked) { if (u.startsWith('blob:')) URL.revokeObjectURL(u); return }
      made = u
      setSrc(u)
    }).catch((e: unknown) => {
      console.warn('audio preview unavailable:', e instanceof Error ? e.message : String(e))
      setSrc('')
    })
    return () => {
      revoked = true
      if (made.startsWith('blob:')) URL.revokeObjectURL(made)
    }
  }, [url])
  return src
}

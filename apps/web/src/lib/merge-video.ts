import { FFmpeg } from '@ffmpeg/ffmpeg'
import { toBlobURL } from '@ffmpeg/util'

let ffmpeg: FFmpeg | null = null

/**
 * FFmpeg WASM を初回のみロード（~25MB、キャッシュされる）
 */
async function getFFmpeg(onProgress?: (msg: string) => void): Promise<FFmpeg> {
  if (ffmpeg?.loaded) return ffmpeg

  onProgress?.('FFmpegを読み込み中（初回のみ）...')
  ffmpeg = new FFmpeg()

  const baseURL = 'https://unpkg.com/@ffmpeg/core@0.12.6/dist/esm'
  await ffmpeg.load({
    coreURL: await toBlobURL(`${baseURL}/ffmpeg-core.js`, 'text/javascript'),
    wasmURL: await toBlobURL(`${baseURL}/ffmpeg-core.wasm`, 'application/wasm'),
  })

  return ffmpeg
}

/**
 * 動画(.mp4) + 音声(.mp3) → 結合済み動画(.mp4)
 * 映像はコピーし、ナレーションは映像の長さに合わせる
 */
export async function mergeVideoAudio(
  videoUrl: string,
  audioUrl: string,
  onProgress?: (msg: string) => void,
): Promise<Blob> {


  onProgress?.('ファイルを取得中...')
  // 認証済み音声の blob: URL は変更しない。HTTP のみキャッシュを避ける。
  async function readMedia(source: string, kind: string) {
    const url = new URL(source, window.location.href)
    if (url.protocol === 'https:' || url.protocol === 'http:') {
      url.searchParams.set('t', String(Date.now()))
    }
    const response = await fetch(url)
    if (!response.ok) throw new Error(kind + 'を取得できません（' + response.status + '）')
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (!bytes.length) throw new Error(kind + 'が空です')
    return bytes
  }
  if (!audioUrl) {
    // 個別ナレーションがない場合は既存の動画の音声を確認。旧音声URLは使わない。
    const bytes = await readMedia(videoUrl, '動画')
    onProgress?.('動画内の音声を確認中...')
    const ctx = new OfflineAudioContext(1, 1, 16000)
    const audio = await ctx.decodeAudioData(bytes.slice().buffer).catch(() => null)
    if (!audio || !audio.getChannelData(0).some(sample => Math.abs(sample) > 0.001)) {
      throw new Error('動画内の音声を確認できません。リールナレーションを生成してください。')
    }
    return new Blob([bytes], { type: 'video/mp4' })
  }

  const ff = await getFFmpeg(onProgress)
  onProgress?.("ファイルを取得中...")
  const [videoData, audioData] = await Promise.all([
    readMedia(videoUrl, '動画'),
    readMedia(audioUrl, '音声'),
  ])

  const id = crypto.randomUUID()
  const video = id + '.mp4'
  const audio = id + '.mp3'
  const output = id + '-final.mp4'
  try {
    await ff.writeFile(video, videoData)
    await ff.writeFile(audio, audioData)
    onProgress?.('動画と音声を結合中...')
    const status = await ff.exec([
      '-i', video, '-i', audio,
      '-map', '0:v:0', '-map', '1:a:0',
      '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k',
      '-af', 'apad', '-shortest', '-y', output,
    ])
    if (status !== 0) throw new Error('動画と音声を結合できませんでした')
    const data = await ff.readFile(output)
    if (typeof data === 'string' || !data.length) throw new Error('結合結果が空です')
    return new Blob([new Uint8Array(data)], { type: 'video/mp4' })
  } finally {
    await Promise.allSettled([video, audio, output].map(path => ff.deleteFile(path)))
    onProgress?.('')
  }
}

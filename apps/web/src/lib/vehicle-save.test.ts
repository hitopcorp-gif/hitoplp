import { beforeEach, describe, expect, it, vi } from 'vitest'

// 偽の Firestore（車両データ1件）
let data: Record<string, unknown> | null
const snap = () => ({ id: 'car-1', exists: () => data !== null, data: () => data })
vi.mock('@/lib/firebase', () => ({ db: {}, auth: {} }))
vi.mock('firebase/firestore', () => ({
  doc: () => ({}),
  getDoc: async () => snap(),
  serverTimestamp: () => 'now',
  runTransaction: async (_db: unknown, work: (tx: unknown) => Promise<unknown>) =>
    work({ get: async () => snap(), update: (_ref: unknown, u: Record<string, unknown>) => { data = { ...data, ...u } } }),
}))
const apiFetch = vi.fn()
const uploadObject = vi.fn()
vi.mock('./api', () => ({ apiFetch, uploadObject, API_BASE: '' }))
vi.mock('./lp-generator', () => ({ generateLpHtml: () => '<html></html>' }))

const { saveVehicleEdits, readVehicleAt } = await import('./vehicle-save')
const { listVehicle } = await import('./publish')

beforeEach(() => {
  data = { editRev: 3, slug: 'car', basicInfo: { name: 'Car', year: 2020 }, photos: [], mark: '人の直し' }
  apiFetch.mockReset()
  uploadObject.mockReset()
})

describe('編集の保存', () => {
  it('読んだ時のままなら保存して、編集番号を1増やす', async () => {
    expect(await saveVehicleEdits('car-1', 3, { mark: '新しい直し' })).toBe(4)
    expect(data).toMatchObject({ mark: '新しい直し', editRev: 4 })
  })

  it('ほかで直されていたら断り、人の直しを消さない', async () => {
    await expect(saveVehicleEdits('car-1', 2, { mark: '古い画面の値' })).rejects.toThrow('ほかで直されました。読み直してください。')
    expect(data).toMatchObject({ mark: '人の直し', editRev: 3 })
  })
})

describe('公開する車両データ', () => {
  it('読んだ時のままなら返す。編集番号の無い車は 0', async () => {
    expect((await readVehicleAt('car-1', 3)).id).toBe('car-1')
    delete data!.editRev
    expect((await readVehicleAt('car-1', 0)).id).toBe('car-1')
  })

  it('画面が読んだ後に直されていたら断る。片付けた車・無い車も断る', async () => {
    await expect(readVehicleAt('car-1', 2)).rejects.toThrow('ほかで直されました。読み直してください。')
    data!.archivedAt = 'x'
    await expect(readVehicleAt('car-1', 3)).rejects.toThrow('片付け済み')
    data = null
    await expect(readVehicleAt('car-1', 3)).rejects.toThrow('見つかりません')
  })

  it('一覧の更新に、読んだ車両データと価格の版を付けて送る。409 の文はそのまま出す', async () => {
    const vehicle = await readVehicleAt('car-1', 3)
    const input = { vehicle, content: {} as never, status: 'published' as const, expectedVersion: 5, expectedPricingVersion: 2 }
    apiFetch.mockResolvedValueOnce(Response.json({ listingVersion: 6, status: 'published', notice: null }))
    await listVehicle(input, () => {})
    expect(JSON.parse(apiFetch.mock.calls[0][1].body)).toMatchObject({ expectedVersion: 5, expectedEditRev: 3, expectedPricingVersion: 2 })
    apiFetch.mockResolvedValueOnce(Response.json({ error: 'ほかで直されました。読み直してください。' }, { status: 409 }))
    await expect(listVehicle(input, () => {})).rejects.toThrow(/^ほかで直されました。読み直してください。$/)
  })
})

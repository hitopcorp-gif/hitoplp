import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { AccordionSection } from '@/components/vehicle-detail/edit-primitives'
import { CategoryControl } from '@/components/vehicle-detail/CategoryControl'
import { getPricing, savePricing, type AdItems, type PricingInput } from '@/lib/stock-api'
import { initialPricing, missingItems, yenFromInput, yenText } from '@/lib/pricing-form'
import { specOf } from '@/lib/publish'
import type { CarBasicInfo } from '@/types'

// 価格欄（増える入力はここだけ）。「保存（サイトにすぐ反映）」の1ボタン。
// 車名・年式・走行距離・車検・修復歴は基本情報から出る（打ち直さない）。分類は自動で、直したい時だけ下で変える

const input = 'w-full border-b border-white/20 bg-transparent py-2 text-sm text-white focus:border-brand-gold focus:outline-none'
const label = 'text-xs tracking-widest text-white/40'

function Field({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <label className="block space-y-1">
      <span className={label}>{title}</span>
      {children}
    </label>
  )
}

export function PricingSection({ slug, vehicleId, basicInfo, published, onLoaded, onSaved }: {
  slug: string
  vehicleId: string
  basicInfo: CarBasicInfo
  published: boolean
  onLoaded: (version: number) => void // 価格欄に出した版（公開の時はこの版で照らす）
  onSaved: (version: number) => void
}) {
  const [form, setForm] = useState<PricingInput | null>(null)
  const [version, setVersion] = useState(0)
  const [total, setTotal] = useState('')
  const [body, setBody] = useState('')
  const [tax, setTax] = useState('')
  const [monthlyFees, setMonthlyFees] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [ok, setOk] = useState('')

  useEffect(() => {
    let alive = true
    getPricing(slug).then(({ entry, monthlyFees: on }) => {
      if (!alive) return
      setMonthlyFees(on)
      setTax(entry?.annualAutoTaxYen ? String(entry.annualAutoTaxYen) : '')
      const init = initialPricing(entry, basicInfo)
      setForm(init)
      setVersion(entry?.version ?? 0)
      onLoaded(entry?.version ?? 0)
      setTotal(init.totalPriceYen ? String(init.totalPriceYen) : '')
      setBody(init.bodyPriceYen ? String(init.bodyPriceYen) : '')
    }).catch((e: unknown) => alive && setError(e instanceof Error ? e.message : '価格を読めませんでした'))
    return () => { alive = false }
    // basicInfo は初期値の候補に一度使うだけ（入力中の基本情報の変更で価格欄を巻き戻さない）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug])

  if (!form) {
    return (
      <AccordionSection title="価格" defaultOpen>
        <p className="text-sm text-white/30">{error || '読み込み中...'}</p>
      </AccordionSection>
    )
  }

  const current: PricingInput = {
    ...form, totalPriceYen: yenFromInput(total), bodyPriceYen: yenFromInput(body),
    ...(monthlyFees ? { annualAutoTaxYen: yenFromInput(tax) } : {}),
  }
  const missing = missingItems(current, monthlyFees, specOf(basicInfo))
  const set = (patch: Partial<PricingInput>) => setForm({ ...form, ...patch })
  const setAd = (patch: Partial<AdItems>) => setForm({ ...form, adItems: { ...form.adItems, ...patch } })

  async function save() {
    setSaving(true)
    setError('')
    setOk('')
    try {
      // 下書きでも、公開の時と同じ関数で基本情報から仕様を作って送る（初めて公開した時から価格が出る）
      const saved = await savePricing(slug, { ...current, vehicleId }, version, specOf(basicInfo))
      setVersion(saved.entry.version)
      // 公開中・売約の車は、Worker が確かめた実際の表示に合わせて案内する
      setOk(saved.shown === true ? '保存しました。サイトの価格も新しくなりました。'
        : saved.shown === false ? '保存しました。サイトでは「価格はお問い合わせください」のままです（ASK・項目の不足・登録月の期限切れ）。'
          : published ? '保存しました。' : '保存しました。公開した時にサイトへ出ます。')
      onSaved(saved.entry.version)
    } catch (e) {
      setError(e instanceof Error ? e.message : '価格を保存できませんでした')
    } finally {
      setSaving(false)
    }
  }

  const fees = current.totalPriceYen && current.bodyPriceYen ? current.totalPriceYen - current.bodyPriceYen : null
  const monthMode = form.registrationTiming === 'current' ? 'current' : 'month'

  return (
    <AccordionSection title="価格" defaultOpen>
      <p className="text-xs text-white/40">
        {basicInfo.name}・{basicInfo.year}年式・走行 {basicInfo.mileage || '—'}・車検 {basicInfo.shaken || '—'}・修復歴 {basicInfo.hasRepairHistory ? 'あり' : 'なし'}（基本情報から）
      </p>
      <label className="flex items-center gap-2 text-sm text-white/70">
        <input type="checkbox" checked={form.isAsk} onChange={(e) => set({ isAsk: e.target.checked })} />
        ASK（価格はお問い合わせください）
      </label>
      {!form.isAsk && (
        <div className="grid grid-cols-2 gap-4">
          <Field title="支払総額（円）"><input className={input} inputMode="numeric" value={total} onChange={(e) => setTotal(e.target.value)} placeholder="例 1,298,000" /></Field>
          <Field title="車両本体（円）"><input className={input} inputMode="numeric" value={body} onChange={(e) => setBody(e.target.value)} placeholder="例 1,180,000" /></Field>
          <p className="col-span-2 text-xs text-white/40">支払総額 {yenText(current.totalPriceYen)}（車両本体 {yenText(current.bodyPriceYen)}・諸費用 {yenText(fees)}）</p>
          <Field title="登録時期">
            <select className={input} value={monthMode} onChange={(e) => set({ registrationTiming: e.target.value === 'current' ? 'current' : '' })}>
              <option value="current">当月登録（毎月そのまま続く）</option>
              <option value="month">月を決める</option>
            </select>
            {monthMode === 'month' && <input type="month" className={input} value={form.registrationTiming} onChange={(e) => set({ registrationTiming: e.target.value })} />}
          </Field>
          {monthlyFees && monthMode === 'current' && (
            <Field title="自動車税の年額（円・月割りの未経過分を毎月計算します）"><input className={input} inputMode="numeric" value={tax} onChange={(e) => setTax(e.target.value)} placeholder="例 36,000" /></Field>
          )}
          <Field title="登録地域"><input className={input} value={form.registrationRegion} onChange={(e) => set({ registrationRegion: e.target.value })} placeholder="例 福岡県内" /></Field>
          <Field title="納車条件"><input className={input} value={form.deliveryTerms} onChange={(e) => set({ deliveryTerms: e.target.value })} placeholder="例 店頭納車" /></Field>
          <Field title="初度登録年月"><input type="month" className={input} value={form.adItems.firstRegistration} onChange={(e) => setAd({ firstRegistration: e.target.value })} /></Field>
          <Field title="定期点検整備">
            <select className={input} value={form.adItems.inspection} onChange={(e) => setAd({ inspection: e.target.value as AdItems['inspection'] })}>
              <option value="">選ぶ</option><option value="with">あり</option><option value="without">なし</option>
            </select>
          </Field>
          <Field title="リサイクル料金">
            <select className={input} value={form.adItems.recycle} onChange={(e) => setAd({ recycle: e.target.value as AdItems['recycle'] })}>
              <option value="">選ぶ</option><option value="deposited">預託済み</option><option value="not_deposited">未預託</option>
            </select>
          </Field>
          <Field title="保証">
            <select className={input} value={form.adItems.warranty.has ? 'yes' : 'no'} onChange={(e) => setAd({ warranty: { ...form.adItems.warranty, has: e.target.value === 'yes' } })}>
              <option value="no">なし</option><option value="yes">あり</option>
            </select>
          </Field>
          {form.adItems.warranty.has && (
            <>
              <Field title="保証期間"><input className={input} value={form.adItems.warranty.period} onChange={(e) => setAd({ warranty: { ...form.adItems.warranty, period: e.target.value } })} placeholder="例 3か月" /></Field>
              <Field title="保証走行距離"><input className={input} value={form.adItems.warranty.distance} onChange={(e) => setAd({ warranty: { ...form.adItems.warranty, distance: e.target.value } })} placeholder="例 3,000km（無制限なら「無制限」）" /></Field>
            </>
          )}
          <Field title="塗色"><input className={input} value={form.adItems.color} onChange={(e) => setAd({ color: e.target.value })} /></Field>
          <Field title="車台番号の下3桁"><input className={input} value={form.adItems.chassisLast3} onChange={(e) => setAd({ chassisLast3: e.target.value.trim().slice(-3) })} /></Field>
          <Field title="メーター交換">
            <select className={input} value={form.adItems.meter.exchanged ? 'yes' : 'no'} onChange={(e) => setAd({ meter: { ...form.adItems.meter, exchanged: e.target.value === 'yes' } })}>
              <option value="no">なし</option><option value="yes">あり</option>
            </select>
          </Field>
          {form.adItems.meter.exchanged && (
            <>
              <Field title="交換前の距離"><input className={input} value={form.adItems.meter.before} onChange={(e) => setAd({ meter: { ...form.adItems.meter, before: e.target.value } })} placeholder="例 12万km（分からなければ「不明」）" /></Field>
              <Field title="交換後の距離"><input className={input} value={form.adItems.meter.after} onChange={(e) => setAd({ meter: { ...form.adItems.meter, after: e.target.value } })} placeholder="例 3万km" /></Field>
            </>
          )}
        </div>
      )}
      {missing.length > 0 && (
        <p className="text-xs text-white/40">あと {missing.join('・')} が入ると、サイトに価格が出ます（それまでは「価格はお問い合わせください」）。</p>
      )}
      {error && <p className="text-xs text-red-400 border border-red-900/40 bg-red-900/10 px-3 py-2">{error}</p>}
      {ok && <p className="text-xs text-brand-gold border border-brand-gold/30 bg-brand-gold/5 px-3 py-2">{ok}</p>}
      <Button onClick={save} disabled={saving || (monthMode === 'month' && !/^\d{4}-\d{2}$/.test(form.registrationTiming))} className="w-full">
        {saving ? '保存中...' : '保存（サイトにすぐ反映）'}
      </Button>
      <CategoryControl slug={slug} vehicleId={vehicleId} />
    </AccordionSection>
  )
}

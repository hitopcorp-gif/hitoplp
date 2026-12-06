import { Check } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { AccordionSection, EditField, EditTextarea } from '@/components/vehicle-detail/edit-primitives'
import { EditBasicInfoSection } from '@/components/vehicle-detail/EditBasicInfoSection'
import { EditPhotosSection } from '@/components/vehicle-detail/EditPhotosSection'
import type { CarBasicInfo, CarPhoto, GeneratedContent } from '@/types'
import type { ReactNode } from 'react'

// 編集タブ（本文・基本情報・写真）。価格欄は pricing に差し込む（保存ボタンは別。サイトにすぐ反映）
export function EditTab({
  pricing,
  content,
  onChange,
  onSave,
  saving,
  saveError,
  saveOk,
  basicInfo,
  onBasicInfoChange,
  photos,
  onPhotosChange,
  detailPhotoUrls,
  onDetailPhotoUrlsChange,
}: {
  pricing: ReactNode
  content: GeneratedContent
  onChange: (c: GeneratedContent) => void
  onSave: () => void
  saving: boolean
  saveError: string
  saveOk: boolean
  basicInfo: CarBasicInfo
  onBasicInfoChange: (b: CarBasicInfo) => void
  photos: CarPhoto[]
  onPhotosChange: (p: CarPhoto[]) => void
  detailPhotoUrls: [string, string, string, string] | undefined
  onDetailPhotoUrlsChange: (urls: [string, string, string, string]) => void
}) {
  const allUrls = photos.map((p) => p.url)
  const slots: [string, string, string, string] = detailPhotoUrls ?? ['', '', '', '']

  return (
    <div className="max-w-2xl space-y-4">
      {pricing}

      {/* 基本情報（車両データ） */}
      <EditBasicInfoSection
        value={basicInfo}
        onChange={onBasicInfoChange}
      />

      {/* 写真管理 */}
      <EditPhotosSection
        value={photos}
        onChange={onPhotosChange}
      />

      {/* Hero section */}
      <AccordionSection title="ヒーロー / メインコピー" defaultOpen>
        <EditField
          label="車名（日本語）"
          value={content.nameJa ?? ''}
          onChange={(v) => onChange({ ...content, nameJa: v })}
        />
        <EditField
          label="サブタイトル"
          value={content.subtitle}
          onChange={(v) => onChange({ ...content, subtitle: v })}
        />
        <EditField
          label="英語コピー"
          value={content.englishCopy}
          onChange={(v) => onChange({ ...content, englishCopy: v })}
        />
        <EditField
          label="プルクォート 1"
          value={content.pullQuote1}
          onChange={(v) => onChange({ ...content, pullQuote1: v })}
        />
        <EditField
          label="プルクォート 2"
          value={content.pullQuote2 ?? ''}
          onChange={(v) => onChange({ ...content, pullQuote2: v })}
        />
      </AccordionSection>

      {/* Section 1 */}
      <AccordionSection title="セクション 1">
        <EditField
          label="タイトル"
          value={content.section1.title}
          onChange={(v) => onChange({ ...content, section1: { ...content.section1, title: v } })}
        />
        <EditField
          label="サブタイトル"
          value={content.section1.subtitle}
          onChange={(v) => onChange({ ...content, section1: { ...content.section1, subtitle: v } })}
        />
        <EditTextarea
          label="ストーリー"
          value={content.section1.story}
          onChange={(v) => onChange({ ...content, section1: { ...content.section1, story: v } })}
        />
      </AccordionSection>

      {/* Section 2 */}
      <AccordionSection title="セクション 2">
        <EditField
          label="タイトル"
          value={content.section2.title}
          onChange={(v) => onChange({ ...content, section2: { ...content.section2, title: v } })}
        />
        <EditField
          label="サブタイトル"
          value={content.section2.subtitle}
          onChange={(v) => onChange({ ...content, section2: { ...content.section2, subtitle: v } })}
        />
        <EditTextarea
          label="ストーリー"
          value={content.section2.story}
          onChange={(v) => onChange({ ...content, section2: { ...content.section2, story: v } })}
        />
      </AccordionSection>

      {/* Section 3 / Details */}
      <AccordionSection title="セクション 3 / ディテール">
        <EditField
          label="タイトル"
          value={content.section3.title}
          onChange={(v) => onChange({ ...content, section3: { ...content.section3, title: v } })}
        />
        <EditField
          label="サブタイトル"
          value={content.section3.subtitle}
          onChange={(v) => onChange({ ...content, section3: { ...content.section3, subtitle: v } })}
        />
        <div className="grid grid-cols-2 gap-4 pt-2">
          {(content.section3?.details ?? []).slice(0, 4).map((detail, i) => (
            <div key={i} className="space-y-2 border border-white/5 p-3">
              <EditField
                label={`ディテール ${i + 1} キャプション`}
                value={detail.caption}
                onChange={(v) => {
                  const details = [...(content.section3.details ?? [])]
                  details[i] = { ...details[i], caption: v }
                  onChange({ ...content, section3: { ...content.section3, details } })
                }}
              />
              <EditTextarea
                label="説明"
                value={detail.description}
                onChange={(v) => {
                  const details = [...(content.section3.details ?? [])]
                  details[i] = { ...details[i], description: v }
                  onChange({ ...content, section3: { ...content.section3, details } })
                }}
                rows={3}
              />
              {/* Photo picker */}
              <div className="flex flex-wrap gap-1.5 pt-1">
                {allUrls.map((url) => (
                  <button
                    key={url}
                    type="button"
                    onClick={() => {
                      const next: [string, string, string, string] = [...slots] as [string, string, string, string]
                      next[i] = url
                      onDetailPhotoUrlsChange(next)
                    }}
                    className={`relative w-12 h-12 overflow-hidden border-2 transition-all ${
                      slots[i] === url ? 'border-brand-gold' : 'border-white/10 hover:border-white/30'
                    }`}
                  >
                    <img src={url} alt="" className="w-full h-full object-cover" />
                    {slots[i] === url && (
                      <div className="absolute inset-0 bg-brand-gold/30 flex items-center justify-center">
                        <Check className="w-3 h-3 text-white" />
                      </div>
                    )}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      </AccordionSection>

      {/* SEO */}
      <AccordionSection title="SEO">
        <EditField
          label="メタディスクリプション"
          value={content.seo?.metaDescription ?? ''}
          onChange={(v) => onChange({ ...content, seo: { ...content.seo!, metaDescription: v, keywords: content.seo?.keywords ?? '', ogDescription: content.seo?.ogDescription ?? '' } })}
        />
        <EditField
          label="キーワード"
          value={content.seo?.keywords ?? ''}
          onChange={(v) => onChange({ ...content, seo: { ...content.seo!, metaDescription: content.seo?.metaDescription ?? '', keywords: v, ogDescription: content.seo?.ogDescription ?? '' } })}
        />
        <EditField
          label="OG ディスクリプション"
          value={content.seo?.ogDescription ?? ''}
          onChange={(v) => onChange({ ...content, seo: { ...content.seo!, metaDescription: content.seo?.metaDescription ?? '', keywords: content.seo?.keywords ?? '', ogDescription: v } })}
        />
      </AccordionSection>

      {/* Narration text (read-only preview, full edit in Audio tab) */}
      <AccordionSection title="ナレーションテキスト">
        <EditTextarea
          label="ナレーション原稿（音声タブで詳細編集・再生成）"
          value={content.narrationText ?? ''}
          onChange={(v) => onChange({ ...content, narrationText: v })}
          rows={8}
        />
      </AccordionSection>

      {saveError && <p className="text-xs text-red-400 border border-red-900/40 bg-red-900/10 px-3 py-2">{saveError}</p>}
      {saveOk && <p className="text-xs text-brand-gold border border-brand-gold/30 bg-brand-gold/5 px-3 py-2">保存しました</p>}
      <Button onClick={onSave} disabled={saving} className="w-full">
        {saving ? '保存中...' : '変更を保存'}
      </Button>
    </div>
  )
}
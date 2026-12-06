import { esc, inquiryUrl, SITE, yen } from './site'
import type { EffectivePrice } from './pricing'
import type { PublishedSpec } from './listing'
import { replaceExplicitMoney } from './money'

// ── 配信時に在庫ページへ差し込む部品（ヘッダー・フッター・価格欄・相談ボタン・売約の案内・音声）──

export function navHtml(): string {
  return `<nav class="nav hx-nav">
  <a href="${SITE.origin}/" class="hx-brand" aria-label="HI-TOP トップへ">
    <img src="${SITE.logo}" class="nav-shield" alt="HI-TOP">
    <span class="hx-rule" aria-hidden="true"></span>
    <span class="hx-brand-txt"><span>STOCK</span><span>AUTO TRENDS</span></span>
  </a>
  <a href="${SITE.stockBase}" class="hx-back sans">← BACK TO LIST</a>
</nav>`
}

export function footerHtml(siteLinks: boolean, year: number): string {
  const extra = siteLinks
    ? `<a href="${SITE.service}">整備・車検</a><a href="${SITE.american}">アメ車の在庫</a><a href="${SITE.vintage}">ヴィンテージカーの在庫</a>`
    : ''
  return `<footer class="hx-ft">
  <div class="w">
    <p class="hx-ft-name">${SITE.name}<span>（${SITE.nameJa}）</span></p>
    <p>〒${SITE.postal} ${SITE.address}</p>
    <p>TEL <a href="${SITE.telHref}">${SITE.tel}</a>　営業時間 ${SITE.hours}・${SITE.holiday}</p>
    <p class="hx-ft-links"><a href="${SITE.auto}">HI-TOP AUTO TRENDS</a><a href="${SITE.stockBase}">在庫一覧</a>${extra}<a href="${SITE.carsensor}" target="_blank" rel="noopener">カーセンサー ↗</a></p>
    <p class="hx-ft-copy">© ${year} ${SITE.name}</p>
  </div>
</footer>`
}

const TEL_ICON = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M22 16.92v3a2 2 0 01-2.18 2 19.79 19.79 0 01-8.63-3.07A19.5 19.5 0 013.07 11a19.79 19.79 0 01-3-8.58A2 2 0 012 2.21h3a2 2 0 012 1.72c.127.96.361 1.903.7 2.81a2 2 0 01-.45 2.11L6.91 9.91a16 16 0 006.18 6.18l1.27-1.27a2 2 0 012.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0122 16.92z"/></svg>'

// 販売中の車の「この車について相談する」（ヒーロー直下と、ページ下の相談の段）
export function consultHtml(siteLinks: boolean, carName: string, canonical: string, extraClass = ''): string {
  return `<div class="hx-consult ${extraClass}">
  <p class="hx-consult-lbl sans">この車について相談する</p>
  <div class="hx-consult-btns">
    <a href="${SITE.telHref}" class="hx-btn hx-pri sans">${TEL_ICON}電話 ${SITE.tel}</a>
    <a href="${SITE.line}" target="_blank" rel="noopener" class="hx-btn sans">LINE で相談</a>
    <a href="${esc(inquiryUrl(siteLinks, carName, canonical))}" class="hx-btn sans">フォームで相談</a>
  </div>
</div>`
}

// 売約車: 購入の電話・LINE ボタンは出さず、同じ種類の在庫と電話の案内（B10）
export function soldGuideHtml(siteLinks: boolean, categoryUrl: string | null, links: boolean): string {
  const find = links ? (siteLinks && categoryUrl ? categoryUrl : SITE.stockBase) : SITE.stockBase
  return `<section class="cta hx-sold">
  <div class="w">
    <p class="hx-sold-msg">この車は売約済みです</p>
    <p class="hx-sold-sub sans">同じ種類のお車をお探しの方は、在庫をご覧いただくか、お電話でご相談ください。</p>
    <div class="hx-consult-btns">
      <a href="${esc(find)}" class="hx-btn hx-pri sans">同じ種類の在庫を探す</a>
      <a href="${SITE.telHref}" class="hx-btn sans">${TEL_ICON}電話 ${SITE.tel}</a>
    </div>
  </div>
</section>`
}

export function ctaHtml(siteLinks: boolean, carName: string, canonical: string): string {
  return `<section class="cta hx-cta">
  <div class="w">
    <p class="cta-copy">この車の話を、聞いてみる</p>
    ${consultHtml(siteLinks, carName, canonical, 'hx-consult-foot')}
  </div>
</section>`
}

// 車名に、本文の仕様欄と同じエンジン・ミッション・駆動方式を添えて主な仕様区分とする
function specClass(spec: PublishedSpec): string {
  const parts = [spec.engine, spec.transmission, spec.drive].map((v) => (v ?? '').trim()).filter(Boolean)
  return parts.length ? `${spec.name}（${parts.join('・')}）` : spec.name
}

function adRows(spec: PublishedSpec, p: Extract<EffectivePrice, { kind: 'valid' }>): Array<[string, string]> {
  const a = p.adItems
  const [y, m] = a.firstRegistration.split('-')
  const mileage = a.meter.exchanged
    ? `${spec.mileage}（メーター交換車。交換前 ${a.meter.before.trim()}・交換後 ${a.meter.after.trim()}）`
    : spec.mileage
  return [
    ['車名・主な仕様区分', specClass(spec)],
    ['初度登録年月', `${y}年${Number(m)}月`],
    ['走行距離', mileage],
    ['車検（自動車検査証の有効期限）', spec.shaken],
    ['定期点検整備', a.inspection === 'with' ? '定期点検整備付き' : '定期点検整備なし'],
    ['保証', a.warranty.has ? `保証付き（保証期間 ${a.warranty.period.trim()}・保証走行距離 ${a.warranty.distance.trim()}）` : '保証なし'],
    ['修復歴', spec.hasRepairHistory ? 'あり' : 'なし'],
    ['リサイクル料金', a.recycle === 'deposited'
      ? '預託済み（リサイクル預託金相当額を支払総額に含みます）'
      : '未預託（廃棄時にリサイクル料金の支払いが必要です）'],
    ['塗色', a.color.trim()],
    // 全桁を貼られても、出すのは下3桁だけ
    ['車台番号（下3桁）', a.chassisLast3.trim().slice(-3)],
  ]
}

// 価格欄。有効な価格がある時だけ支払総額を主表示し、すぐ横に条件、必要表示事項を並べる
export function priceHtml(price: EffectivePrice, spec: PublishedSpec | undefined): string {
  if (price.kind !== 'valid' || !spec) {
    return `<div class="price-blk hx-price">
      <span class="price-lbl sans">価格</span>
      <span class="hx-price-ask sans">価格はお問い合わせください</span>
    </div>`
  }
  // 必要表示事項の値（本文の仕様欄・社員の入力）に「¥」「円」付きの金額があれば、本文と同じく置き換える
  const rows = adRows(spec, price).map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(replaceExplicitMoney(v))}</dd></div>`).join('')
  return `<div class="price-blk hx-price">
      <span class="price-lbl sans">支払総額</span>
      <div class="hx-price-main">
        <span class="price-num en">${yen(price.totalYen)}</span>
        <p class="hx-price-cond sans">（${esc(price.condition)}）</p>
        <p class="hx-price-break sans">車両本体 ${yen(price.bodyYen)}・諸費用 ${yen(price.feesYen)}</p>
      </div>
    </div>
    <dl class="hx-ad sans">${rows}</dl>`
}

// 音声: 再生ボタンを押した時に初めて音源を設定する（操作前に MP3 を読まない）
export function audioScript(audioUrl: string): string {
  return `<script>
(function(){
  var src=${JSON.stringify(audioUrl)},a=null,isOpen=false;
  function $(id){return document.getElementById(id)}
  var bar=$('audio-bar'),heroCta=$('hero-audio-cta'),floatBtn=$('audio-float'),toggle=$('audio-toggle');
  var playI=$('play-icon'),pauseI=$('pause-icon'),prog=$('audio-progress'),progBar=$('audio-progress-bar'),timeD=$('audio-time');
  if(!bar||!floatBtn||!toggle)return;
  var hero=$('hero'),heroH=hero?hero.offsetHeight:600;
  function fmt(s){if(!isFinite(s))return '0:00';var m=Math.floor(s/60),x=Math.floor(s%60);return m+':'+(x<10?'0':'')+x;}
  function au(){if(!a){a=new Audio(src);a.ontimeupdate=function(){if(prog&&a.duration)prog.style.width=(a.currentTime/a.duration*100)+'%';if(timeD)timeD.textContent=fmt(a.currentTime)+' / '+fmt(a.duration);};a.onended=function(){pause();if(prog)prog.style.width='0%';};}return a;}
  function icons(p){if(playI)playI.style.display=p?'none':'block';if(pauseI)pauseI.style.display=p?'block':'none';}
  function play(){au().play();icons(true);bar.classList.add('playing');}
  function pause(){if(a)a.pause();icons(false);bar.classList.remove('playing');}
  function openBar(){isOpen=true;bar.classList.add('open');floatBtn.classList.remove('visible');if(heroCta)heroCta.style.display='none';}
  function closeBar(){isOpen=false;bar.classList.remove('open');pause();checkFloat();}
  function checkFloat(){if(isOpen)return;var past=window.scrollY>heroH*0.8;floatBtn.classList.toggle('visible',past);if(heroCta)heroCta.style.opacity=past?'0':'1';}
  window.addEventListener('scroll',checkFloat,{passive:true});
  function start(){openBar();play();}
  if(heroCta)heroCta.onclick=start;
  floatBtn.onclick=start;
  toggle.onclick=function(){if(!a||a.paused)play();else pause();};
  var close=$('audio-close');if(close)close.onclick=closeBar;
  if(progBar)progBar.onclick=function(e){if(!a||!a.duration)return;var r=progBar.getBoundingClientRect();a.currentTime=((e.clientX-r.left)/r.width)*a.duration;};
})();
</script>`
}

// 保存済みの本文に音声の部品が無い車（初回の音声作成に失敗した車など）に、後から付いた音声を出す小さな再生ボタン。
// 押した時だけ音源を読む
export function audioStandalone(audioUrl: string): string {
  return `<button type="button" id="hx-audio" class="hx-audio" aria-pressed="false">▶ この車の話を聞く</button>
<script>
(function(){
  var src=${JSON.stringify(audioUrl)},a=null,b=document.getElementById('hx-audio');
  if(!b)return;
  function au(){if(!a){a=new Audio(src);a.onended=function(){b.textContent='▶ この車の話を聞く';b.setAttribute('aria-pressed','false');};}return a;}
  b.onclick=function(){var x=au();if(x.paused){x.play();b.textContent='❚❚ 止める';b.setAttribute('aria-pressed','true');}else{x.pause();b.textContent='▶ この車の話を聞く';b.setAttribute('aria-pressed','false');}};
})();
</script>`
}

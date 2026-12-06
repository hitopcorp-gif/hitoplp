// ── 配信時に在庫ページへ足す CSS ──
// PRICE_CSS は価格欄・売約の案内（SERVE_MODE=minimal でも使う）。FULL_CSS は見た目の書き換え（full の時だけ）。

export const PRICE_CSS = `<style id="hx-price-css">
.hx-price{flex-wrap:wrap;align-items:baseline}
.hx-audio{position:fixed;right:16px;bottom:16px;z-index:50;min-height:44px;padding:10px 18px;border:1px solid rgba(255,255,255,.4);background:rgba(10,10,10,.85);color:#f5f3ee;font-size:14px;cursor:pointer}
@media (prefers-reduced-motion:reduce){.r{opacity:1!important;transform:none!important}}
.hx-price .price-lbl,.hx-price-cond,.hx-price-break,.hx-price-ask,.hx-ad{font-size:12px!important}
.hx-price-main{display:flex;flex-direction:column;gap:8px}
.hx-price-cond{color:rgba(245,245,240,.75);letter-spacing:.04em;line-height:1.7;max-width:680px}
.hx-price-break{color:rgba(245,245,240,.75);letter-spacing:.06em}
.hx-price-ask{font-size:15px!important;color:#F5F5F0;letter-spacing:.08em}
.hx-ad{margin-top:28px;display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:0 32px;max-width:900px}
.hx-ad div{display:flex;justify-content:space-between;gap:16px;padding:10px 0;border-bottom:1px solid rgba(255,255,255,.08)}
.hx-ad dt{color:#A8A8A2;flex-shrink:0}.hx-ad dd{color:#F5F5F0;text-align:right}
.hx-sold{text-align:center;padding:72px 0}
.hx-sold-msg{font-family:'Noto Sans JP',sans-serif;font-size:15px;letter-spacing:.1em;color:#F5F5F0;margin-bottom:12px}
.hx-sold-sub{font-size:13px;color:rgba(245,245,240,.75);line-height:1.8;margin-bottom:24px}
.hx-consult-btns{display:flex;flex-wrap:wrap;gap:12px;justify-content:center}
.hx-btn{display:inline-flex;align-items:center;justify-content:center;gap:10px;min-height:44px;padding:12px 24px;border:1px solid rgba(255,255,255,.28);color:#F5F5F0;font-size:13px;letter-spacing:.08em;text-decoration:none}
.hx-btn.hx-pri{background:#C4A265;border-color:#C4A265;color:#0A0A0A}
</style>`

export const FULL_CSS = `<style id="hx-full-css">
.nav.hx-nav{align-items:center}
.hx-brand{display:flex;align-items:center;gap:14px;text-decoration:none}
.hx-rule{width:1px;height:32px;background:rgba(255,255,255,.35)}
.hx-brand-txt{display:flex;flex-direction:column;gap:4px;font-family:'Satoshi',sans-serif;font-size:12px;letter-spacing:.24em;color:rgba(255,255,255,.85)}
.hx-back{font-size:12px;letter-spacing:.14em;color:rgba(255,255,255,.8);text-decoration:none;min-height:44px;display:inline-flex;align-items:center}
.hero-name.en{font-size:clamp(24px,3.4vw,46px)!important}
h1.hero-name-ja{font-family:'Noto Sans JP',sans-serif;font-weight:500;font-size:clamp(26px,3.8vw,50px)!important;letter-spacing:.06em;line-height:1.3;color:#fff;margin-top:14px}
.hero-label,.s-hint span,.s-eyebrow,.di-n,.sp-k,.price-lbl,.nav-tag,.mob-strip-count,.hero-audio-label,.audio-float-label,.ft-info p,.cta-btn{font-size:12px!important}
[style*="font-size:10px"],[style*="font-size:9px"],[style*="font-size:11px"]{font-size:12px!important}
.hero-name-ja,.hero-label,.hero-sub,.hero-en,.hero-name-line{opacity:1;transform:none}
.hx-consult{padding:28px clamp(24px,5vw,80px);text-align:center}
.hx-consult-lbl{font-size:13px;letter-spacing:.12em;color:rgba(245,245,240,.85);margin-bottom:14px}
.hx-consult-hero{border-bottom:1px solid rgba(255,255,255,.06)}
.hx-ft{border-top:1px solid rgba(255,255,255,.08);padding:48px 0;font-family:'Noto Sans JP',sans-serif}
.hx-ft p{font-size:12px;color:rgba(245,245,240,.75);line-height:2;letter-spacing:.06em}
.hx-ft .hx-ft-name{font-size:14px;color:#F5F5F0;letter-spacing:.12em}
.hx-ft a{color:inherit;text-decoration:underline;text-underline-offset:3px}
.hx-ft-links{display:flex;flex-wrap:wrap;gap:4px 20px;margin-top:8px}
.hx-ft-links a{min-height:44px;display:inline-flex;align-items:center}
@media(max-width:640px){.hx-brand-txt{font-size:12px;letter-spacing:.18em}.hx-consult{padding:20px 16px}.hx-btn{flex:1 1 100%}}
</style>`

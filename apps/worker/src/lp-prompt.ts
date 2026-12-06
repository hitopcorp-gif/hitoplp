import Anthropic from '@anthropic-ai/sdk'
import type { CarBasicInfo, ColorTemplate, GeneratedContent, Situation } from './types'

// ── LP 記事の AI 生成（/api/generate と /api/admin/lp/create で共有）──
// 価格は原稿の材料に渡さない（音声・SNS に金額が入らないように。価格は配信時に Worker が出す）。

// ── LP記事生成のシステムプロンプト（/api/generate と /api/admin/lp/create で共有）──
export const LP_SYSTEM_PROMPT = `あなたはLEONやCar Magazineに寄稿する自動車ジャーナリスト。
HI-TOP CORPORATIONが福岡・北九州で手がけた1台について記事を書く。
哲学：「My Passion is One Code」——1台だけを選び抜く店だ。

【文章スタイル：LEONジャーナリスト文体】
「実は〜」「知られていないのが〜」「〜という事実がある」「意外なことに〜」
——読者が「へえ、そうだったのか」と膝を打つ事実と豆知識を文章の核に置く。

技術的な事実 → 読者の驚き → この個体への着地、という流れで書く。

【文章の例】
「新型Defenderがアルミモノコックを採用した時、旧来のオフローダーファンは
 眉をひそめた。だが実は、このボディこそが全てを変えた。錆びない。軽い。
 剛性の取り方が根本から違う。そのアルミの地肌に纏わせたサテングレーは、
 従来の塗装では出せない深みを出す。光の角度で表情を変える。それがHI-TOPの選択だ。」

「ランドローバーの開発チームが2リッター直4をDefenderに積んだ理由を、
 批判した人が多かった。だが低回転域から500Nm近いトルクを絞り出すこの設計は、
 実は都市部での扱いやすさと高速の余裕を同時に解決した答えだった。
 3万kmという距離は、まだこのエンジンが本来のキャラクターを見せていない時期だ。」

【ルール】
- モデル固有の技術・歴史・開発背景の豆知識を必ず盛り込む
- 「実は」「意外にも」的な"知識の驚き"を1セクションに最低1つ入れる
- 豆知識はHI-TOPカスタムまたはこの個体に必ず着地させる
- 一文は短く（最長50字）。体言止め多用
- 五感描写（視覚・音・振動・温度）を入れる
- スペック数値は文中に自然に溶け込ませる
- 「あなた」不使用

【禁止】
圧倒的、至高、官能的、ラグジュアリーな、プレミアムな、極上、贅沢、珠玉、
唯一無二、最高峰、「まさに」「まるで」「特別な体験」「非日常」

必ずJSON形式のみで回答。前置き・後書き・説明文は一切不要。`

// ── シチュエーション別プロンプト（apps/web/src/lib/ai.ts のミラー）──
const SITUATION_PROMPTS: Record<Situation, string> = {
  city: '都市の風景の中での存在感。信号待ち、合流、駐車場。周囲の視線。',
  coast: '風、光、水平線。窓を開けた空気の変化。ゆったりとした時間。',
  travel: '距離と時間の感覚。景色の変化。目的地は書かない。過程を書く。荷物、同乗者の快適性。',
  night: '光と影のコントラスト。街灯、ヘッドライト、ネオン。音は低く、空気は冷たい。',
  speed: '加速、ブレーキング、コーナリング。Gの描写。排気音の変化。法定速度内。',
  possession: 'ガレージ、ディテール、歴史。素材感。年月の味わい。眺める時間の価値。',
}

const SITUATION_LABELS: Record<Situation, string> = {
  city: '街を走る',
  coast: '海岸線を流す',
  travel: '旅に出る',
  night: '夜を纏う',
  speed: '速さを味わう',
  possession: '所有する歓び',
}

// ── basicInfo + situation + colorTemplate から /api/generate に渡す prompt を組み立てる
//    （apps/web/src/lib/ai.ts の generateContent と完全一致 = ナレーション 1500-1800字 + ElevenLabs v3 タグ付き）──
export function buildLpUserPrompt(
  basicInfo: CarBasicInfo,
  situation: Situation,
  colorTemplate: ColorTemplate,
): string {
  return `
━━ 車両データ ━━
車名: ${basicInfo.name}
年式: ${basicInfo.year}年
走行距離: ${basicInfo.mileage}
修復歴: ${basicInfo.hasRepairHistory ? 'あり' : 'なし'}
車検: ${basicInfo.shaken}
ミッション: ${basicInfo.transmission}
駆動方式: ${basicInfo.drive}
エンジン: ${basicInfo.engine}${basicInfo.maxPower ? `\n最高出力: ${basicInfo.maxPower}` : ''}${basicInfo.maxTorque ? `\n最大トルク: ${basicInfo.maxTorque}` : ''}
（価格は在庫ページの価格欄にだけ出すので、本文・投稿文・ナレーションに金額を書かないこと）

━━ HI-TOPカスタム内容 ━━
${basicInfo.customContent}

━━ シチュエーション ━━
${SITUATION_LABELS[situation]}：${SITUATION_PROMPTS[situation]}
${basicInfo.tagline ? `\n一行コピー指定: ${basicInfo.tagline}` : ''}
カラーテンプレート: ${colorTemplate}

以下のJSON形式で出力してください（他のテキスト不要）：
{
  "nameJa": "（車名の日本語表記。例: ランドローバー ディフェンダー 110 / ポルシェ 911 カレラ）",
  "subtitle": "（15〜25文字。車の本質を詩的に）",
  "englishCopy": "（2〜4 words）",
  "section1": {
    "title": "（英語1word）",
    "subtitle": "（日本語10〜20文字）",
    "story": "（300〜400文字。このモデル固有の設計哲学・エンジニアリングの豆知識・歴史的背景を入れつつ、HI-TOPカスタムと五感描写で結びつける）"
  },
  "section2": {
    "title": "（英語1word）",
    "subtitle": "（日本語10〜20文字）",
    "story": "（300〜400文字。走り・機能・スペックの話をモデル固有の特性と絡めて書く）"
  },
  "section3": {
    "title": "（英語1word）",
    "subtitle": "（日本語10〜20文字）",
    "details": [
      {"caption": "（10〜20文字）", "description": "（70〜90文字。カスタムの技術的な背景や面白い事実を含める）"},
      {"caption": "（10〜20文字）", "description": "（70〜90文字）"},
      {"caption": "（10〜20文字）", "description": "（70〜90文字）"},
      {"caption": "（10〜20文字）", "description": "（70〜90文字）"}
    ]
  },
  "pullQuote1": "（20〜40文字。このモデルの本質を突いた、思わず膝を打つ一文）",
  "pullQuote2": "（20〜40文字、任意）",
  "igCaption": "（Instagram投稿文。300文字以内。改行OK）",
  "igHashtags": "（ハッシュタグ5個以内。車種名、ブランド名、#HiTopCorp を優先。汎用タグ（#car #luxury）は使わない）",
  "tweetText": "（140文字以内のツイート文）",
  "reelNarration": "（15秒リール用ナレーション。【重要】タグ・ポーズを除いた本文は必ず60〜70文字以内。これを超えると15秒に収まらない。短く、鋭く。ルール：車名から始めない。記事の中で最もインパクトのある一節から入る。「実は…」「一切の…」「残ったのは…」のような、聴いた人が「ん？何の話？」と止まるフックから始める。【構成】フック1文＋補足1文＋ブランドメッセージ。合計2〜3文。それ以上は長すぎる。【締めくくり】最後にブランドメッセージを入れる。必ず「ハイトップコーポレーション」のフルネームと「マイ パッション イズ ワン コード」を含めること。ElevenLabs v3オーディオタグ付き。冒頭は [confident] で始める。締めは [pause 1s][calm] でブランドメッセージ。数字はすべてカタカナ読みで書く。参考例（これがちょうど15秒）：[confident] 実は、クロスオーバーSUVという言葉は存在しなかった。[pause 0.8s] ハリアーが創り出した概念だ。[pause 1s][calm] ハイトップコーポレーション。[pause 0.5s] マイ パッション イズ ワン コード。）",
  "seo": {
    "metaDescription": "（60〜120文字。検索結果に表示される説明文。車名・年式・特徴を自然に含める。HI-TOP CORPORATIONの名前も入れる）",
    "keywords": "（カンマ区切り10〜15個。車名、ブランド、車種カテゴリ、年式、特徴的なスペック、HI-TOP等）",
    "ogDescription": "（80〜120文字。SNSシェア時の説明文。感性に訴える表現で。subtitleより詳しく）"
  },
  "narrationText": "（音声読み上げ用テキスト。【絶対遵守】文字数は最低1500文字、最大1800文字（タグ・空白含む）。1500文字未満は失敗とみなす。記事全体（section1+2+3+pullQuote+締めエピソード）を1つの連続したナレーションとして再構成し、十分なボリュームで書ききること。【重要：数字の読み方】音声合成が正しく読めるよう、数字はすべて日本語の読みで書くこと。数字はカタカナで音を書くこと。例: 2.0→ニーテンゼロ、V8→ブイハチ、4WD→ヨンダブリューディー、300ps→サンビャクピーエス、6速→ロクソク、1960年→センキュウヒャクロクジュウネン、110→ヒャクジュウ。アルファベット略語もカタカナで書く（AMG→エーエムジー、GT→ジーティー）。固有名詞の読み：HI-TOP→ハイトップ、HI-TOP JOURNAL→ハイトップジャーナル、HI-TOP CORPORATION→ハイトップコーポレーション。以下のElevenLabs v3オーディオタグを適切に挿入すること：[calm]落ち着いたトーン（本文ベース）、[whispers]囁き（五感の繊細な描写）、[confident]自信のあるトーン（プルクォート・決め台詞）、[slow pace]ゆっくり（冒頭・重要フレーズ）、[pause Xs]間（セクション間に1〜2秒）。冒頭は[deep, authoritative]＋[pause 1.5s]で車名から始め、セクション間に[pause 1.5s]を入れ、プルクォートは[confident]で読む。【構成・文字数の目安】①冒頭の車名導入: 50字前後 → ②section1の物語展開（モデル固有の歴史・豆知識・五感描写）: 350-450字 → ③section2の物語展開（走り・スペック・カスタム）: 350-450字 → ④section3のディテール語り: 200-300字 → ⑤pullQuote 響き直し: 50-100字 → ⑥締めエピソード（情景・人生のワンシーン）: 300-400字 → ⑦ブランドメッセージ: 100字前後。合計1500-1800字。【締めくくり】ナレーション終盤は2段構成にする。①[calm]または[whispers]で、この車にまつわるジーンとくる短いエピソードや情景描写を入れる（3〜5文）。その車が誰かの人生の一場面にどう寄り添うか、オーナーになった未来の一瞬、あるいはこの車が歩んできた時間への敬意など。聴いている人の心に残る小話にすること。毎回まったく異なるストーリーで。②その後[pause 1.5s]を挟み、[confident]でハイトップのブランドメッセージで締める。毎回異なる表現で、以下を自然に織り交ぜること：会社名『ハイトップ』『ハイトップコーポレーション』、スローガン『マイ パッション イズ ワン コード』。定型文にせず、車や記事の内容に合わせて毎回変えること。【再確認】出力前に narrationText の文字数を数え、1500未満なら追加描写を入れて1500を超えるまで書くこと。）"
}
`.trim()
}

// ── Anthropic を呼んで GeneratedContent を返す共通関数 ──
export async function generateLpContent(
  apiKey: string,
  basicInfo: CarBasicInfo,
  situation: Situation,
  colorTemplate: ColorTemplate,
): Promise<GeneratedContent> {
  const wikiContext = await fetchWikiContext(basicInfo.name)
  const userPrompt = buildLpUserPrompt(basicInfo, situation, colorTemplate)

  const client = new Anthropic({ apiKey })
  const message = await client.messages.create({
    model: 'claude-sonnet-4-6',
    max_tokens: 8192,
    system: LP_SYSTEM_PROMPT,
    messages: [{
      role: 'user',
      content: wikiContext
        ? `【このモデルの参考知識（Wikipedia）】\n${wikiContext}\n\n━━━━━━━━━━\n\n${userPrompt}`
        : userPrompt,
    }],
  })

  const text = message.content[0].type === 'text' ? message.content[0].text : ''
  const jsonMatch = text.match(/\{[\s\S]*\}/)
  if (!jsonMatch) throw new Error('JSON not found in Anthropic response')

  return JSON.parse(jsonMatch[0]) as GeneratedContent
}

// ── Wikipedia知識取得ヘルパー ──
export async function fetchWikiContext(carName: string): Promise<string> {
  try {
    // 日本語Wikipediaで検索
    const searchUrl = `https://ja.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(carName)}&srlimit=1&format=json&origin=*`
    const searchRes = await fetch(searchUrl)
    const searchData = await searchRes.json() as { query?: { search?: Array<{ title: string }> } }
    const title = searchData.query?.search?.[0]?.title
    if (!title) throw new Error('not found')

    const extractUrl = `https://ja.wikipedia.org/w/api.php?action=query&prop=extracts&exintro=true&explaintext=true&titles=${encodeURIComponent(title)}&format=json&origin=*`
    const extractRes = await fetch(extractUrl)
    const extractData = await extractRes.json() as { query?: { pages?: Record<string, { extract?: string }> } }
    const pages = extractData.query?.pages ?? {}
    const extract = Object.values(pages)[0]?.extract ?? ''
    return extract.slice(0, 1200)
  } catch {
    return ''
  }
}


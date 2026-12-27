"use strict";

// lite-ai-chat: Gemini / ChatGPT / Muse のWeb版を軽くする content script。
//  1. 重いCSS（アニメーション、トランジション、backdrop-filter、影、
//     グラデーション）を止める。フォントのシステムフォント化は
//     独立設定で、初期状態では触らない
//  2. 長い会話の古いメッセージを非表示にしてDOM描画を減らす（ボタンで戻せる）
//  3. サイドバーを丸ごと隠す（ボタンで戻せる）。隠さない場合は履歴を絞る
//  4. 装飾・提案チップ・宣伝・免責文・アバター等を隠し、
//     メッセージ操作ボタンはホバー時だけ出す
//  5. 極端モード: 見た目をほぼ素のHTMLにする。背景・色・影・角丸・
//     余白の装飾を全部剥がし、白地に黒文字、リンクは青下線、
//     ボタンと入力欄は枠だけの素朴な見た目にする（ポップアップで戻せる）
//
// 入力欄の保護が最優先。Geminiでは入力欄を含む大きなコンテナにも
// enable-aurora のような装飾系クラスが付くため、クラス名の部分一致で
// 隠すと入力欄ごと消える（実際に起きた）。そのため:
//  - 装飾セレクタは部分一致の広いものをやめ、葉要素寄りに絞る
//  - 編集可能要素（入力欄）を含む要素は、どの経路でも絶対に隠さない
//  - 最後に、入力欄とその祖先から非表示クラスを剥がす安全網を回す

const DEFAULTS = {
  enabled: true,
  extremeMode: true,
  reduceEffects: true,
  trimHistory: true,
  keepRecent: 10,
  hideSidebar: true,
  limitSidebar: true,
  sidebarLimit: 10,
  hideDecor: true,
  // 背景・グラデーション・画像等を削る設定は初期OFF。
  // 文字が見えなくなる環境があったため、必要な人だけONにする。
  stripExtra: false,
  // フォントは初期状態では触らない。必要な人だけONにする。
  // 既存設定にこのキーがない場合も false になり、サイト本来の
  // フォントに戻る。
  stripFont: false,
  lacV2: false,
  lacV3: false,
};

let settings = { ...DEFAULTS };
let showOldMessages = false;
let showAllSidebar = false;
let showSidebar = false;
let hiddenMessageCount = 0;
let hiddenSidebarCount = 0;
let sidebarHidden = false;

const SITE = location.hostname.includes("gemini")
  ? "gemini"
  : location.hostname.includes("chatgpt")
    ? "chatgpt"
    : "claude";

// 入力欄そのもの。検索ボックス（input）は含めない。
// サイドバーを隠しても検索ボックスごと消えてよいし、
// 逆に検索ボックスを守るとサイドバーが隠せなくなる。
const PROTECTED_SELECTOR = [
  "rich-textarea",
  "textarea",
  '[contenteditable="true"]',
  '[contenteditable=""]',
  '[role="textbox"]',
  "#prompt-textarea",
  ".ql-editor",
  ".ProseMirror",
].join(",");

function containsProtected(el) {
  return (
    el.matches(PROTECTED_SELECTOR) ||
    !!el.querySelector(PROTECTED_SELECTOR)
  );
}

// 要素を隠す唯一の入口。入力欄を含む要素は隠さず、
// 代わりに背景・グラデーションだけ剥がす。
function setHidden(el, shouldHide) {
  if (shouldHide && containsProtected(el)) {
    el.classList.remove("lac-hidden");
    el.classList.add("lac-flat");
    return false;
  }
  el.classList.toggle("lac-hidden", shouldHide);
  if (!shouldHide) el.classList.remove("lac-flat");
  return shouldHide;
}

// 安全網: 入力欄とその祖先に非表示クラスが残っていたら剥がす。
function unhideProtected() {
  for (const el of document.querySelectorAll(PROTECTED_SELECTOR)) {
    for (let node = el; node; node = node.parentElement) {
      node.classList.remove("lac-hidden");
    }
  }
}

// メッセージ要素の候補。外側の要素を優先する順に並べる。
const MESSAGE_SELECTORS = {
  chatgpt: [
    'article[data-testid^="conversation-turn-"]',
    "[data-message-author-role]",
  ],
  claude: [
    '[data-testid="user-message"]',
    ".font-claude-message",
    ".font-claude-response",
  ],
  gemini: ["user-query", "model-response", ".conversation-container"],
};

// サイドバーの履歴リンクの候補。
const SIDEBAR_LINK_SELECTORS = {
  chatgpt: ['nav a[href^="/c/"]', '#history a[href^="/c/"]'],
  claude: ['nav a[href^="/chat/"]', 'aside a[href^="/chat/"]'],
  gemini: [
    'mat-sidenav a[href^="/app/"]',
    'side-navigation-content a[href^="/app/"]',
    '[data-test-id="conversation"]',
  ],
};

// サイドバー本体の候補。履歴リンクを含むものだけ採用する。
const SIDEBAR_SELECTORS = {
  chatgpt: [
    "#stage-slideover-sidebar",
    '[data-testid="sidebar"]',
    "nav[aria-label]",
  ],
  claude: ["nav", "aside"],
  gemini: ["mat-sidenav", "side-navigation-content", "bard-sidenav"],
};

// 装飾・余分なUIの候補。
// [class*="aurora"] のような広い部分一致も使うが、hideDecor 側で
// 「文字もボタンも入力欄も含まない空の装飾」だけを隠し、
// それ以外（入力欄の祖先など）は背景だけ剥がす。入力欄は消えない。
const DECOR_SELECTORS = [
  ".aurora-background",
  '[class*="aurora"]',
  '[class*="glow"]',
  '[class*="gradient"]',
  '[class*="blob"]',
  '[class*="blur-blob"]',
  '[class*="background-effect"]',
  '[class*="bg-effect"]',
  '[class*="hero-background"]',
  '[class*="ambient"]',
  ".input-gradient",
  '[class*="upsell"]',
  '[class*="promo-banner"]',
  '[data-testid="prompt-suggestion"]',
  '[data-testid="suggestion-chip"]',
  "suggestion-chip",
  ".suggestion-chip",
  '[data-test-id="suggestion-chip"]',
  ".disclaimer",
  '[class*="disclaimer-text"]',
];

const SITE_DECOR_SELECTORS = {
  gemini: [
    ".bard-text", // ロゴ文字
    ".greeting",
    '[class*="zero-state"] [class*="suggestion"]',
    "prompt-suggestion",
    ".capabilities-disclaimer",
    '[data-test-id="gem-upsell"]',
  ],
  chatgpt: [
    '[data-testid="suggestion"]',
    '[class*="suggestion"] button',
    '[data-testid="upsell"]',
  ],
  claude: [
    '[data-testid="suggestion"]',
    '[class*="suggestion-chip"]',
  ],
};

const STYLE = `
html.lac-enabled.lac-effects *,
html.lac-enabled.lac-effects *::before,
html.lac-enabled.lac-effects *::after {
  animation: none !important;
  transition: none !important;
  scroll-behavior: auto !important;
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
  box-shadow: none !important;
  text-shadow: none !important;
  filter: none !important;
  mix-blend-mode: normal !important;
  will-change: auto !important;
}
/* フォントは独立設定。ONのときだけWebフォントの描画をやめて
   システムフォントにする（コードは等幅のまま）。
   OFFなら極端モードでもサイト本来のフォントを触らない。 */
html.lac-enabled.lac-font body,
html.lac-enabled.lac-font button,
html.lac-enabled.lac-font input,
html.lac-enabled.lac-font textarea,
html.lac-enabled.lac-font select,
html.lac-enabled.lac-font [contenteditable] {
  font-family: system-ui, sans-serif !important;
}
html.lac-enabled.lac-font.lac-extreme *,
html.lac-enabled.lac-font.lac-extreme *::before,
html.lac-enabled.lac-font.lac-extreme *::after {
  font-family: system-ui, sans-serif !important;
}
html.lac-enabled.lac-font pre,
html.lac-enabled.lac-font code,
html.lac-enabled.lac-font.lac-extreme pre,
html.lac-enabled.lac-font.lac-extreme code {
  font-family: ui-monospace, monospace !important;
}
/* 背景画像・グラデーションを全要素・擬似要素から剥がす。
   Geminiの青いaurora（ぶわ〜ん）もこれで消える。土台は単色だけ残す。
   グラデーション文字は単色に戻して読めるようにする。 */
html.lac-enabled.lac-strip,
html.lac-enabled.lac-strip body {
  background-image: none !important;
}
html.lac-enabled.lac-strip *,
html.lac-enabled.lac-strip *::before,
html.lac-enabled.lac-strip *::after {
  background-image: none !important;
  box-shadow: none !important;
  text-shadow: none !important;
  filter: none !important;
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
  mix-blend-mode: normal !important;
  will-change: auto !important;
}
html.lac-enabled.lac-strip [class*="gradient"] {
  -webkit-text-fill-color: currentColor !important;
}
/* 装飾系クラスを持つ要素は、背景色の青いぼかし玉ごと透明にする。
   入力欄を含む祖先にも付くことがあるが、透明にするのは背景だけなので
   入力欄・本文・ボタンはそのまま見える。 */
html.lac-enabled.lac-strip [class*="aurora"],
html.lac-enabled.lac-strip [class*="glow"],
html.lac-enabled.lac-strip [class*="blob"],
html.lac-enabled.lac-strip [class*="ambient"] {
  background-color: transparent !important;
  background-image: none !important;
  filter: none !important;
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
  box-shadow: none !important;
  animation: none !important;
}
/* 背景を剥がすと土台は白地になるので、文字色も必ず黒に寄せる。
   これがないと、ダークテーマの白文字が白地に残って読めなくなる
   （極端モードOFF・背景削るONで実際に起きた）。
   極端モードの文字色強制を、背景を削る設定にも適用する。 */
html.lac-enabled.lac-strip {
  background: #fff !important;
  color: #000 !important;
  color-scheme: light !important;
  --gem-sys-color--on-surface: #000 !important;
  --gem-sys-color--on-surface-variant: #333 !important;
  --gem-sys-color--surface: #fff !important;
  --gem-sys-color--surface-container: #fff !important;
  --gem-sys-color--surface-container-low: #fff !important;
  --gem-sys-color--surface-container-high: #f4f4f4 !important;
  --mat-sys-on-surface: #000 !important;
  --mat-sys-on-surface-variant: #333 !important;
  --mat-sys-surface: #fff !important;
  --mdc-theme-on-surface: #000 !important;
  --mdc-theme-surface: #fff !important;
  --text-primary: #000 !important;
  --text-secondary: #333 !important;
  --text-tertiary: #555 !important;
  --main-surface-primary: #fff !important;
  --main-surface-secondary: #f4f4f4 !important;
  --sidebar-surface-primary: #fff !important;
  --bg-000: #fff !important;
  --bg-100: #fff !important;
  --bg-200: #f4f4f4 !important;
  --text-000: #000 !important;
  --text-100: #000 !important;
  --text-200: #333 !important;
  --text-300: #333 !important;
  --text-400: #555 !important;
  --text-500: #555 !important;
}
html.lac-enabled.lac-strip body {
  background: #fff !important;
  color: #000 !important;
}
html.lac-enabled.lac-strip *,
html.lac-enabled.lac-strip *::before,
html.lac-enabled.lac-strip *::after {
  /* inheritだと途中の要素やShadow DOM境界で白文字が残ることがある */
  color: #000 !important;
  -webkit-text-fill-color: #000 !important;
  caret-color: #000 !important;
}
html.lac-enabled.lac-strip a {
  color: #00e !important;
  -webkit-text-fill-color: #00e !important;
}
/* ボタンは暗い地に白文字のことがあるので、地も明るくする */
html.lac-enabled.lac-strip button,
html.lac-enabled.lac-strip [role="button"],
html.lac-enabled.lac-strip select {
  background-color: #eee !important;
  color: #000 !important;
  -webkit-text-fill-color: #000 !important;
}
html.lac-enabled.lac-strip button:disabled {
  color: #666 !important;
  -webkit-text-fill-color: #666 !important;
}
html.lac-enabled.lac-strip rich-textarea,
html.lac-enabled.lac-strip textarea,
html.lac-enabled.lac-strip input,
html.lac-enabled.lac-strip [contenteditable="true"],
html.lac-enabled.lac-strip [contenteditable=""],
html.lac-enabled.lac-strip [role="textbox"],
html.lac-enabled.lac-strip .ql-editor,
html.lac-enabled.lac-strip .ProseMirror {
  background-color: #fff !important;
  color: #000 !important;
  -webkit-text-fill-color: #000 !important;
  caret-color: #000 !important;
}
html.lac-enabled.lac-strip svg,
html.lac-enabled.lac-strip svg * {
  color: #000 !important;
  fill: #000 !important;
}
html.lac-enabled.lac-strip ::placeholder {
  color: #666 !important;
  -webkit-text-fill-color: #666 !important;
  opacity: 1 !important;
}
html.lac-enabled.lac-strip ::selection {
  background: #bcd6ff !important;
  color: #000 !important;
  -webkit-text-fill-color: #000 !important;
}
/* 画像は小さく。クリックすれば元の表示に戻れるサイトが多い */
html.lac-enabled.lac-strip img {
  max-height: 25vh !important;
  object-fit: contain;
}
/* アバターは消す */
html.lac-enabled.lac-strip [class*="avatar"] img,
html.lac-enabled.lac-strip img[alt*="avatar" i] {
  display: none !important;
}
/* 長いコード・表でレイアウトを膨らませない */
html.lac-enabled.lac-strip pre {
  max-height: 300px;
  overflow: auto;
  content-visibility: auto;
  contain-intrinsic-size: auto 200px;
}
/* メッセージ操作ボタン（コピー等）はホバー／フォーカス時だけ */
html.lac-enabled.lac-strip message-actions,
html.lac-enabled.lac-strip [class*="message-actions"],
html.lac-enabled.lac-strip [data-testid="message-actions"] {
  opacity: 0 !important;
  pointer-events: none !important;
}
html.lac-enabled.lac-strip message-actions:hover,
html.lac-enabled.lac-strip [class*="message-actions"]:hover,
html.lac-enabled.lac-strip [data-testid="message-actions"]:hover,
html.lac-enabled.lac-strip *:hover > message-actions,
html.lac-enabled.lac-strip *:focus-within > message-actions {
  opacity: 1 !important;
  pointer-events: auto !important;
}
/* Gemini: サイドバーを隠したら本文の左余白も詰める */
html.lac-enabled.lac-no-sidebar mat-sidenav-content {
  margin-left: 0 !important;
}
html.lac-enabled .lac-msg {
  content-visibility: auto;
  contain-intrinsic-size: auto 400px;
}
html.lac-enabled .lac-hidden {
  display: none !important;
}
/* 入力欄を含む装飾コンテナは、隠す代わりに背景だけ剥がす */
html.lac-enabled .lac-flat {
  background-color: transparent !important;
  background-image: none !important;
  animation: none !important;
  box-shadow: none !important;
  text-shadow: none !important;
  filter: none !important;
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
}
/* 入力欄自体は常に見える状態を保つ（祖先の display:none には
   JS側のガードで対処する。ここでは透明化系だけ防ぐ） */
html.lac-enabled rich-textarea,
html.lac-enabled textarea,
html.lac-enabled [contenteditable="true"],
html.lac-enabled [role="textbox"] {
  visibility: visible !important;
  opacity: 1 !important;
}
/* ---- 極端モード: CSSほぼなし、素のHTMLに近づける ----
   レイアウト（display / position / flex）とスクロールは壊さない。
   剥がすのは見た目の装飾だけ: 背景・色・影・角丸・枠・余白・
   擬似要素の飾り。フォントは独立設定がONのときだけ触る。
   白地に黒文字、リンクは青下線。
   入力欄とボタンは枠だけ残して使える状態を保つ。 */
html.lac-enabled.lac-extreme {
  background: #fff !important;
  color: #000 !important;
  color-scheme: light !important;
  /* ダークテーマ側の色変数を白地用に上書きする。
     これをしないと、背景だけ白くなって文字色変数が白のまま残り、
     白地に白文字で読めなくなる（特にGemini）。 */
  --gem-sys-color--on-surface: #000 !important;
  --gem-sys-color--on-surface-variant: #333 !important;
  --gem-sys-color--surface: #fff !important;
  --gem-sys-color--surface-container: #fff !important;
  --gem-sys-color--surface-container-low: #fff !important;
  --gem-sys-color--surface-container-high: #f4f4f4 !important;
  --mat-sys-on-surface: #000 !important;
  --mat-sys-on-surface-variant: #333 !important;
  --mat-sys-surface: #fff !important;
  --mdc-theme-on-surface: #000 !important;
  --mdc-theme-surface: #fff !important;
  --text-primary: #000 !important;
  --text-secondary: #333 !important;
  --text-tertiary: #555 !important;
  --main-surface-primary: #fff !important;
  --main-surface-secondary: #f4f4f4 !important;
  --sidebar-surface-primary: #fff !important;
  --bg-000: #fff !important;
  --bg-100: #fff !important;
  --bg-200: #f4f4f4 !important;
  --text-000: #000 !important;
  --text-100: #000 !important;
  --text-200: #333 !important;
  --text-300: #333 !important;
  --text-400: #555 !important;
  --text-500: #555 !important;
}
html.lac-enabled.lac-extreme body {
  background: #fff !important;
  color: #000 !important;
  font-size: 16px !important;
  line-height: 1.6 !important;
}
html.lac-enabled.lac-extreme *,
html.lac-enabled.lac-extreme *::before,
html.lac-enabled.lac-extreme *::after {
  background-color: transparent !important;
  background-image: none !important;
  /* inheritだと、途中の要素やShadow DOM境界で白文字が残ることがある。
     継承に頼らず全要素を直接黒にする。 */
  color: #000 !important;
  caret-color: #000 !important;
  border: none !important;
  border-radius: 0 !important;
  box-shadow: none !important;
  text-shadow: none !important;
  filter: none !important;
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
  mix-blend-mode: normal !important;
  clip-path: none !important;
  mask: none !important;
  -webkit-mask: none !important;
  transform: none !important;
  animation: none !important;
  transition: none !important;
  scroll-behavior: auto !important;
  letter-spacing: normal !important;
  text-transform: none !important;
  -webkit-text-fill-color: #000 !important;
}
/* 擬似要素の飾り（グラデーション玉、装飾アイコン等）は消す */
html.lac-enabled.lac-extreme *::before,
html.lac-enabled.lac-extreme *::after {
  content: none !important;
}
/* 余白の装飾を剥がす。本文の段落とリストだけ最低限残す */
html.lac-enabled.lac-extreme * {
  margin: 0 !important;
  padding: 0 !important;
  max-width: none !important;
}
html.lac-enabled.lac-extreme p,
html.lac-enabled.lac-extreme li {
  margin: 0.4em 0 !important;
}
html.lac-enabled.lac-extreme ul,
html.lac-enabled.lac-extreme ol {
  padding-left: 1.5em !important;
}
html.lac-enabled.lac-extreme h1 { font-size: 1.5em !important; }
html.lac-enabled.lac-extreme h2 { font-size: 1.3em !important; }
html.lac-enabled.lac-extreme h3 { font-size: 1.15em !important; }
html.lac-enabled.lac-extreme h4,
html.lac-enabled.lac-extreme h5,
html.lac-enabled.lac-extreme h6 { font-size: 1em !important; }
html.lac-enabled.lac-extreme a {
  color: #00e !important;
  -webkit-text-fill-color: #00e !important;
  text-decoration: underline !important;
}
/* ボタンは素のHTMLボタン風に。送信ボタンもこれで見える */
html.lac-enabled.lac-extreme button,
html.lac-enabled.lac-extreme [role="button"],
html.lac-enabled.lac-extreme select {
  background: #eee !important;
  color: #000 !important;
  -webkit-text-fill-color: #000 !important;
  border: 1px solid #888 !important;
  padding: 2px 8px !important;
  cursor: pointer !important;
}
html.lac-enabled.lac-extreme button:disabled {
  color: #666 !important;
  -webkit-text-fill-color: #666 !important;
  cursor: default !important;
}
/* 入力欄は白地に黒枠。ここが消えたり見えなくなったりしないことが最優先 */
html.lac-enabled.lac-extreme rich-textarea,
html.lac-enabled.lac-extreme textarea,
html.lac-enabled.lac-extreme input,
html.lac-enabled.lac-extreme [contenteditable="true"],
html.lac-enabled.lac-extreme [contenteditable=""],
html.lac-enabled.lac-extreme [role="textbox"],
html.lac-enabled.lac-extreme .ql-editor,
html.lac-enabled.lac-extreme .ProseMirror {
  background: #fff !important;
  color: #000 !important;
  -webkit-text-fill-color: #000 !important;
  caret-color: #000 !important;
  border: 1px solid #000 !important;
  padding: 8px !important;
  visibility: visible !important;
  opacity: 1 !important;
  cursor: text !important;
}
html.lac-enabled.lac-extreme :focus-visible {
  outline: 2px solid #00e !important;
  outline-offset: 1px !important;
}
/* コード・表・引用・区切り線は最低限の枠だけ */
html.lac-enabled.lac-extreme pre,
html.lac-enabled.lac-extreme code {
  background: #f4f4f4 !important;
}
html.lac-enabled.lac-extreme pre {
  border: 1px solid #ccc !important;
  padding: 8px !important;
  overflow: auto !important;
}
html.lac-enabled.lac-extreme table {
  border-collapse: collapse !important;
}
html.lac-enabled.lac-extreme th,
html.lac-enabled.lac-extreme td {
  border: 1px solid #999 !important;
  padding: 2px 6px !important;
}
html.lac-enabled.lac-extreme blockquote {
  border-left: 3px solid #ccc !important;
  padding-left: 0.8em !important;
}
html.lac-enabled.lac-extreme hr {
  border-top: 1px solid #999 !important;
}
html.lac-enabled.lac-extreme img,
html.lac-enabled.lac-extreme video,
html.lac-enabled.lac-extreme canvas {
  max-width: 100% !important;
  max-height: 25vh !important;
  height: auto !important;
}
/* アイコンSVGは黒一色に（送信矢印などが見えるように） */
html.lac-enabled.lac-extreme svg,
html.lac-enabled.lac-extreme svg * {
  color: #000 !important;
  fill: #000 !important;
}
html.lac-enabled.lac-extreme ::placeholder {
  color: #666 !important;
  -webkit-text-fill-color: #666 !important;
  opacity: 1 !important;
}
html.lac-enabled.lac-extreme ::selection {
  background: #bcd6ff !important;
  color: #000 !important;
  -webkit-text-fill-color: #000 !important;
}
#lac-bar {
  position: fixed;
  left: 8px;
  bottom: 8px;
  z-index: 2147483647;
  display: flex;
  gap: 6px;
  font: 12px system-ui, sans-serif;
}
#lac-bar button {
  padding: 4px 10px;
  border: 1px solid rgba(128, 128, 128, 0.5);
  border-radius: 999px;
  background: rgba(32, 32, 32, 0.85);
  color: #eee;
  cursor: pointer;
}
#lac-bar button:hover {
  background: rgba(64, 64, 64, 0.9);
}
`;


// Gemini等のWeb ComponentsはShadow DOMの中に文字色を持つことがあり、
// 通常のスタイルシートでは届かず、白地に白文字が残る。
// 開いているShadow Rootへ文字色だけを直接入れる。
// 背景を削る設定（stripExtra）でも土台が白地になるので、
// 極端モードだけでなく stripExtra がONのときも適用する。
const SHADOW_READABLE_STYLE = `
:host {
  color: #000 !important;
  background-color: transparent !important;
  background-image: none !important;
  --gem-sys-color--on-surface: #000 !important;
  --gem-sys-color--on-surface-variant: #333 !important;
  --gem-sys-color--surface: #fff !important;
  --mat-sys-on-surface: #000 !important;
  --mat-sys-surface: #fff !important;
  --text-primary: #000 !important;
  --text-secondary: #333 !important;
}
*, *::before, *::after, ::slotted(*) {
  color: #000 !important;
  -webkit-text-fill-color: #000 !important;
  caret-color: #000 !important;
  background-color: transparent !important;
  background-image: none !important;
}
a, ::slotted(a) {
  color: #00e !important;
  -webkit-text-fill-color: #00e !important;
}
button, [role="button"], select {
  background: #eee !important;
  color: #000 !important;
  -webkit-text-fill-color: #000 !important;
}
input, textarea, [contenteditable], [role="textbox"] {
  background: #fff !important;
  color: #000 !important;
  -webkit-text-fill-color: #000 !important;
  caret-color: #000 !important;
}
::placeholder {
  color: #666 !important;
  -webkit-text-fill-color: #666 !important;
  opacity: 1 !important;
}
svg, svg * {
  color: #000 !important;
  fill: #000 !important;
}
`;
const lacShadowRoots = new Set();

function applyReadableTextToShadowRoots() {
  const active = !!(
    settings.enabled &&
    (settings.extremeMode || settings.stripExtra)
  );
  if (!active) {
    for (const root of lacShadowRoots) {
      for (const style of root.querySelectorAll(
        "#lac-shadow-readable, #lac-shadow-extreme"
      )) {
        style.remove();
      }
    }
    lacShadowRoots.clear();
    return;
  }
  const visit = (root) => {
    for (const el of root.querySelectorAll("*")) {
      const shadow = el.shadowRoot;
      if (!shadow) continue;
      // 旧バージョンの注入が残っていたら新しいものに替える
      const old = shadow.querySelector("#lac-shadow-extreme");
      if (old) old.remove();
      if (!shadow.querySelector("#lac-shadow-readable")) {
        const style = document.createElement("style");
        style.id = "lac-shadow-readable";
        style.textContent = SHADOW_READABLE_STYLE;
        shadow.appendChild(style);
      }
      lacShadowRoots.add(shadow);
      visit(shadow);
    }
  };
  visit(document);
  for (const root of lacShadowRoots) {
    if (!root.host || !root.host.isConnected) lacShadowRoots.delete(root);
  }
}

function injectStyle() {
  if (document.getElementById("lac-style")) return;
  const style = document.createElement("style");
  style.id = "lac-style";
  style.textContent = STYLE;
  (document.head || document.documentElement).appendChild(style);
}

function applyRootClasses() {
  const root = document.documentElement;
  root.classList.toggle("lac-enabled", !!settings.enabled);
  root.classList.toggle(
    "lac-extreme",
    !!(settings.enabled && settings.extremeMode)
  );
  root.classList.toggle(
    "lac-effects",
    !!(settings.enabled && settings.reduceEffects)
  );
  root.classList.toggle(
    "lac-strip",
    !!(settings.enabled && settings.stripExtra)
  );
  root.classList.toggle(
    "lac-font",
    !!(settings.enabled && settings.stripFont)
  );
  root.classList.toggle("lac-no-sidebar", sidebarHidden);
}

// 候補セレクタ全部の和集合を使う（ユーザー発言とAI応答で
// セレクタが違うサイトがあるため）。
// 入れ子で二重に当たる要素は、外側だけ残す。
function collect(selectors) {
  const found = new Set();
  for (const selector of selectors) {
    try {
      for (const el of document.querySelectorAll(selector)) found.add(el);
    } catch {
      // 壊れたセレクタは飛ばす
    }
  }
  const list = [...found].sort((a, b) =>
    a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1
  );
  return list.filter(
    (el) => !list.some((other) => other !== el && other.contains(el))
  );
}

function trimMessages() {
  const messages = collect(MESSAGE_SELECTORS[SITE]);
  for (const el of messages) el.classList.add("lac-msg");

  const keep = Math.max(2, Number(settings.keepRecent) || DEFAULTS.keepRecent);
  const shouldTrim =
    settings.enabled && settings.trimHistory && !showOldMessages;
  const hideUpTo = shouldTrim ? Math.max(0, messages.length - keep) : 0;

  let hidden = 0;
  messages.forEach((el, i) => {
    if (setHidden(el, i < hideUpTo)) hidden++;
  });
  hiddenMessageCount = hidden;
}

function findSidebar() {
  const candidates = collect(SIDEBAR_SELECTORS[SITE]);
  for (const el of candidates) {
    if (containsProtected(el)) continue;
    // 履歴リンクを含むものだけ。ヘッダーのnav等を誤って隠さない。
    const hasHistory = SIDEBAR_LINK_SELECTORS[SITE].some((selector) => {
      try {
        return !!el.querySelector(selector) || el.matches(selector);
      } catch {
        return false;
      }
    });
    if (hasHistory) return el;
  }
  return null;
}

function handleSidebar() {
  const sidebar = findSidebar();
  const shouldHideSidebar =
    settings.enabled && settings.hideSidebar && !showSidebar && !!sidebar;
  sidebarHidden = shouldHideSidebar
    ? setHidden(sidebar, true)
    : false;
  if (sidebar && !shouldHideSidebar) setHidden(sidebar, false);

  // サイドバー自体を隠している間は、履歴の絞り込みは不要。
  const links = collect(SIDEBAR_LINK_SELECTORS[SITE]);
  const limit = Math.max(
    5,
    Number(settings.sidebarLimit) || DEFAULTS.sidebarLimit
  );
  const shouldLimit =
    settings.enabled &&
    settings.limitSidebar &&
    !showAllSidebar &&
    !sidebarHidden;
  const hideFrom = shouldLimit ? limit : links.length;

  links.forEach((link, i) => {
    const row = link.closest("li") || link;
    setHidden(row, i >= hideFrom);
  });
  hiddenSidebarCount = shouldLimit
    ? Math.max(0, links.length - hideFrom)
    : 0;
}

// 空の装飾だけ隠してよいか。文字・ボタン・リンク・入力欄・
// メッセージ本文を含む要素は隠さず、背景だけ剥がす（lac-flat）。
function isEmptyDecor(el) {
  if (containsProtected(el)) return false;
  if (el.querySelector("button, a, input, select, textarea, [role='button']")) {
    return false;
  }
  if (el.closest(PROTECTED_SELECTOR)) return false;
  const text = (el.textContent || "").trim();
  return text.length === 0;
}

function hideDecor() {
  const shouldHide = !!(settings.enabled && settings.hideDecor);
  const selectors = [...DECOR_SELECTORS, ...SITE_DECOR_SELECTORS[SITE]];
  for (const selector of selectors) {
    let found;
    try {
      found = document.querySelectorAll(selector);
    } catch {
      continue;
    }
    for (const el of found) {
      if (!shouldHide) {
        setHidden(el, false);
      } else if (isEmptyDecor(el)) {
        setHidden(el, true);
      } else {
        // 入力欄の祖先・本文・ボタン入りは隠さない。背景だけ剥がす。
        el.classList.remove("lac-hidden");
        el.classList.add("lac-flat");
      }
    }
  }
  hideDecorativeGraphics(shouldHide);
}

// 装飾SVG・canvasを隠す。ボタンの中のアイコン（送信矢印など）、
// 入力欄・メッセージ本文の中の図は触らない。
function hideDecorativeGraphics(shouldHide) {
  for (const el of document.querySelectorAll("svg, canvas")) {
    const inInteractive = el.closest(
      "button, a, [role='button'], " + PROTECTED_SELECTOR
    );
    const inMessage = MESSAGE_SELECTORS[SITE].some((selector) => {
      try {
        return !!el.closest(selector);
      } catch {
        return false;
      }
    });
    if (inInteractive || inMessage) {
      if (!shouldHide) setHidden(el, false);
      continue;
    }
    const rect = el.getBoundingClientRect();
    const cls = (el.getAttribute("class") || "").toLowerCase();
    const decorative =
      el.getAttribute("aria-hidden") === "true" ||
      el.getAttribute("role") === "presentation" ||
      /aurora|glow|gradient|blob|ambient|decor|background/.test(cls) ||
      rect.width >= 200 ||
      rect.height >= 200;
    if (decorative) setHidden(el, shouldHide);
  }
}

// 画像・動画の読み込みを後回しにする。入力欄の中の添付プレビューは触らない。
function lightenMedia() {
  if (!(settings.enabled && settings.stripExtra)) return;
  for (const img of document.querySelectorAll("img:not([loading])")) {
    if (img.closest(PROTECTED_SELECTOR)) continue;
    img.loading = "lazy";
    img.decoding = "async";
  }
  for (const video of document.querySelectorAll("video")) {
    video.preload = "none";
    video.removeAttribute("autoplay");
    if (!video.paused && !video.controls) video.pause();
  }
  for (const frame of document.querySelectorAll('iframe[aria-hidden="true"]')) {
    setHidden(frame, true);
  }
}

function renderBar() {
  let bar = document.getElementById("lac-bar");
  const items = [];
  if (settings.enabled && settings.trimHistory && hiddenMessageCount > 0) {
    items.push({
      label: `古いメッセージ ${hiddenMessageCount} 件を表示`,
      onClick: () => {
        showOldMessages = true;
        refresh();
      },
    });
  } else if (settings.enabled && settings.trimHistory && showOldMessages) {
    items.push({
      label: "古いメッセージを隠す",
      onClick: () => {
        showOldMessages = false;
        refresh();
      },
    });
  }
  if (settings.enabled && settings.hideSidebar && sidebarHidden) {
    items.push({
      label: "サイドバーを表示",
      onClick: () => {
        showSidebar = true;
        refresh();
      },
    });
  } else if (settings.enabled && settings.hideSidebar && showSidebar) {
    items.push({
      label: "サイドバーを隠す",
      onClick: () => {
        showSidebar = false;
        refresh();
      },
    });
  }
  if (settings.enabled && settings.limitSidebar && hiddenSidebarCount > 0) {
    items.push({
      label: `履歴をすべて表示 (+${hiddenSidebarCount})`,
      onClick: () => {
        showAllSidebar = true;
        refresh();
      },
    });
  } else if (
    settings.enabled &&
    settings.limitSidebar &&
    showAllSidebar &&
    !sidebarHidden
  ) {
    items.push({
      label: "履歴を絞る",
      onClick: () => {
        showAllSidebar = false;
        refresh();
      },
    });
  }

  if (items.length === 0) {
    if (bar) bar.remove();
    return;
  }
  if (!bar) {
    bar = document.createElement("div");
    bar.id = "lac-bar";
    document.body.appendChild(bar);
  }
  // 同じ内容なら作り直さない（MutationObserverとの無限ループ防止）。
  const signature = items.map((item) => item.label).join("|");
  if (bar.dataset.signature === signature) return;
  bar.dataset.signature = signature;
  bar.replaceChildren(
    ...items.map(({ label, onClick }) => {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = label;
      button.addEventListener("click", onClick);
      return button;
    })
  );
}

function refresh() {
  if (!document.body) return;
  if (!settings.enabled) {
    sidebarHidden = false;
    for (const el of document.querySelectorAll(".lac-hidden, .lac-flat")) {
      el.classList.remove("lac-hidden", "lac-flat");
    }
    hiddenMessageCount = 0;
    hiddenSidebarCount = 0;
  } else {
    trimMessages();
    handleSidebar();
    hideDecor();
    lightenMedia();
  }
  applyReadableTextToShadowRoots();
  // 最後に必ず入力欄を守る。
  unhideProtected();
  applyRootClasses();
  renderBar();
}

// ストリーミング中はDOM変更が大量に来るので、まとめて処理する。
let refreshTimer = null;
function scheduleRefresh() {
  if (refreshTimer !== null) return;
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    refresh();
  }, 800);
}

function start() {
  injectStyle();
  applyRootClasses();
  refresh();

  const observer = new MutationObserver((mutations) => {
    // 自分のバーやクラス変更だけなら無視する。
    const relevant = mutations.some(
      (m) =>
        m.type === "childList" &&
        !(m.target.closest && m.target.closest("#lac-bar")) &&
        ![...m.addedNodes, ...m.removedNodes].every(
          (n) => n.id === "lac-bar" || n.id === "lac-style"
        )
    );
    if (relevant) scheduleRefresh();
  });
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
  });
}

chrome.storage.sync.get(DEFAULTS, (stored) => {
  settings = { ...DEFAULTS, ...stored };
  const migrated = {};
  // v2移行: 旧デフォルト（直近20件・履歴30件）のままなら、
  // より削った値に寄せる。自分で変えた人はポップアップで戻せる。
  if (!stored.lacV2) {
    settings.keepRecent = Math.min(
      Number(settings.keepRecent) || DEFAULTS.keepRecent,
      10
    );
    settings.sidebarLimit = Math.min(
      Number(settings.sidebarLimit) || DEFAULTS.sidebarLimit,
      10
    );
    settings.lacV2 = true;
    migrated.keepRecent = settings.keepRecent;
    migrated.sidebarLimit = settings.sidebarLimit;
    migrated.lacV2 = true;
  }
  // v3移行: 「背景・グラデーション・画像等を削る」は初期OFFにする。
  // 旧デフォルトで保存済みのONも一度だけOFFに寄せる。以後ポップアップで
  // ONに戻した場合は、その選択を維持する。
  if (!stored.lacV3) {
    settings.stripExtra = false;
    settings.lacV3 = true;
    migrated.stripExtra = false;
    migrated.lacV3 = true;
  }
  if (Object.keys(migrated).length > 0) {
    chrome.storage.sync.set(migrated);
  }
  if (document.body) {
    start();
  } else {
    document.addEventListener("DOMContentLoaded", start, { once: true });
    // CSSだけは先に効かせる。
    injectStyle();
    applyRootClasses();
  }
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "sync") return;
  for (const [key, { newValue }] of Object.entries(changes)) {
    if (key in DEFAULTS) settings[key] = newValue;
  }
  refresh();
});

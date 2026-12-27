"use strict";

// lite-ai-chat: Gemini / ChatGPT / Muse のWeb版を軽くする content script。
//  1. 重いCSS（アニメーション、トランジション、backdrop-filter、影、
//     グラデーション、Webフォント）を止める
//  2. 長い会話の古いメッセージを非表示にしてDOM描画を減らす（ボタンで戻せる）
//  3. サイドバーを丸ごと隠す（ボタンで戻せる）。隠さない場合は履歴を絞る
//  4. 装飾・提案チップ・宣伝・免責文・アバター等を隠し、
//     メッセージ操作ボタンはホバー時だけ出す
//
// 入力欄の保護が最優先。Geminiでは入力欄を含む大きなコンテナにも
// enable-aurora のような装飾系クラスが付くため、クラス名の部分一致で
// 隠すと入力欄ごと消える（実際に起きた）。そのため:
//  - 装飾セレクタは部分一致の広いものをやめ、葉要素寄りに絞る
//  - 編集可能要素（入力欄）を含む要素は、どの経路でも絶対に隠さない
//  - 最後に、入力欄とその祖先から非表示クラスを剥がす安全網を回す

const DEFAULTS = {
  enabled: true,
  reduceEffects: true,
  trimHistory: true,
  keepRecent: 10,
  hideSidebar: true,
  limitSidebar: true,
  sidebarLimit: 10,
  hideDecor: true,
  stripExtra: true,
  lacV2: false,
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
// [class*="aurora"] のような広い部分一致は使わない。
// Geminiでは入力欄の祖先にも enable-aurora が付いて入力欄が消えた。
const DECOR_SELECTORS = [
  ".aurora-background",
  '[class*="aurora-background"]',
  ".input-gradient",
  '[class*="gradient-overlay"]',
  '[class*="glow-effect"]',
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
/* Webフォントの描画をやめてシステムフォントにする（コードは等幅のまま） */
html.lac-enabled.lac-strip body,
html.lac-enabled.lac-strip button,
html.lac-enabled.lac-strip input,
html.lac-enabled.lac-strip textarea,
html.lac-enabled.lac-strip select,
html.lac-enabled.lac-strip [contenteditable] {
  font-family: system-ui, sans-serif !important;
}
html.lac-enabled.lac-strip pre,
html.lac-enabled.lac-strip code {
  font-family: ui-monospace, monospace !important;
}
/* グラデーション背景を剥がす。グラデーション文字は単色に戻して読めるように */
html.lac-enabled.lac-strip [class*="gradient"] {
  background-image: none !important;
  -webkit-text-fill-color: currentColor !important;
}
/* 画像は小さく。クリックすれば元の表示に戻れるサイトが多い */
html.lac-enabled.lac-strip img {
  max-height: 40vh !important;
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
  background-image: none !important;
  animation: none !important;
  box-shadow: none !important;
  filter: none !important;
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
    "lac-effects",
    !!(settings.enabled && settings.reduceEffects)
  );
  root.classList.toggle(
    "lac-strip",
    !!(settings.enabled && settings.stripExtra)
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
    for (const el of found) setHidden(el, shouldHide);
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
  for (const video of document.querySelectorAll("video:not([preload])")) {
    video.preload = "none";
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
    chrome.storage.sync.set({
      keepRecent: settings.keepRecent,
      sidebarLimit: settings.sidebarLimit,
      lacV2: true,
    });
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

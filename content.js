"use strict";

// lite-ai-chat: Gemini / ChatGPT / Muse のWeb版を軽くする content script。
// やることは3つ。
//  1. 重いCSS（アニメーション、トランジション、backdrop-filter、影）を止める
//  2. 長い会話の古いメッセージを非表示にしてDOM描画を減らす（ボタンで戻せる）
//  3. サイドバーの履歴リストを先頭の一部だけ表示する（ボタンで戻せる）
// サイト側のDOM構造は変わるので、セレクタは複数候補を持ち、
// どれにも当たらなければその機能は黙って何もしない。

const DEFAULTS = {
  enabled: true,
  reduceEffects: true,
  trimHistory: true,
  keepRecent: 20,
  limitSidebar: true,
  sidebarLimit: 30,
  hideDecor: true,
};

let settings = { ...DEFAULTS };
let showOldMessages = false;
let showAllSidebar = false;
let hiddenMessageCount = 0;
let hiddenSidebarCount = 0;

const SITE = location.hostname.includes("gemini")
  ? "gemini"
  : location.hostname.includes("chatgpt")
    ? "chatgpt"
    : "claude";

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

// 装飾要素の候補。消えても操作に影響しないものだけ。
const DECOR_SELECTORS = [
  '[class*="aurora"]',
  '[class*="gradient-overlay"]',
  '[class*="glow-effect"]',
  '[data-testid="prompt-suggestion"]',
];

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
  will-change: auto !important;
}
html.lac-enabled .lac-msg {
  content-visibility: auto;
  contain-intrinsic-size: auto 400px;
}
html.lac-enabled .lac-hidden {
  display: none !important;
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

  messages.forEach((el, i) => {
    el.classList.toggle("lac-hidden", i < hideUpTo);
  });
  hiddenMessageCount = hideUpTo;
}

function limitSidebar() {
  const links = collect(SIDEBAR_LINK_SELECTORS[SITE]);
  const limit = Math.max(
    5,
    Number(settings.sidebarLimit) || DEFAULTS.sidebarLimit
  );
  const shouldLimit =
    settings.enabled && settings.limitSidebar && !showAllSidebar;
  const hideFrom = shouldLimit ? limit : links.length;

  // リンク自体ではなく、行を包む親要素があればそちらを隠す。
  links.forEach((link, i) => {
    const row = link.closest("li") || link;
    row.classList.toggle("lac-hidden", i >= hideFrom);
  });
  hiddenSidebarCount = Math.max(0, links.length - hideFrom);
}

function hideDecor() {
  const shouldHide = !!(settings.enabled && settings.hideDecor);
  for (const selector of DECOR_SELECTORS) {
    let found;
    try {
      found = document.querySelectorAll(selector);
    } catch {
      continue;
    }
    for (const el of found) el.classList.toggle("lac-hidden", shouldHide);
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
  if (settings.enabled && settings.limitSidebar && hiddenSidebarCount > 0) {
    items.push({
      label: `履歴をすべて表示 (+${hiddenSidebarCount})`,
      onClick: () => {
        showAllSidebar = true;
        refresh();
      },
    });
  } else if (settings.enabled && settings.limitSidebar && showAllSidebar) {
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
  applyRootClasses();
  if (!settings.enabled) {
    for (const el of document.querySelectorAll(".lac-hidden")) {
      el.classList.remove("lac-hidden");
    }
    hiddenMessageCount = 0;
    hiddenSidebarCount = 0;
  } else {
    trimMessages();
    limitSidebar();
    hideDecor();
  }
  renderBar();
}

// ストリーミング中はDOM変更が大量に来るので、まとめて処理する。
let refreshTimer = null;
function scheduleRefresh() {
  if (refreshTimer !== null) return;
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    refresh();
  }, 500);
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

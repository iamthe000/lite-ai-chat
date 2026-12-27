"use strict";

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
  stripFont: false,
  lacV2: false,
  lacV3: false,
};

const CHECKBOXES = [
  "enabled",
  "extremeMode",
  "reduceEffects",
  "trimHistory",
  "hideSidebar",
  "limitSidebar",
  "hideDecor",
  "stripExtra",
  "stripFont",
];

chrome.storage.sync.get(DEFAULTS, (settings) => {
  // v3移行: 対象サイトを開く前にポップアップを開いた場合も、
  // 旧デフォルトで保存済みの stripExtra を一度だけOFFに寄せる。
  if (!settings.lacV3) {
    settings.stripExtra = false;
    settings.lacV3 = true;
    chrome.storage.sync.set({ stripExtra: false, lacV3: true });
  }
  for (const key of CHECKBOXES) {
    document.getElementById(key).checked = !!settings[key];
  }
  document.getElementById("keepRecent").value = String(settings.keepRecent);
});

for (const key of CHECKBOXES) {
  document.getElementById(key).addEventListener("change", (event) => {
    chrome.storage.sync.set({ [key]: event.target.checked });
  });
}

document.getElementById("keepRecent").addEventListener("change", (event) => {
  chrome.storage.sync.set({ keepRecent: Number(event.target.value) });
});

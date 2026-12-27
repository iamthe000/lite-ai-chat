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
  stripExtra: true,
  lacV2: false,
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
];

chrome.storage.sync.get(DEFAULTS, (settings) => {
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

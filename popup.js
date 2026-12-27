"use strict";

const DEFAULTS = {
  enabled: true,
  reduceEffects: true,
  trimHistory: true,
  keepRecent: 20,
  limitSidebar: true,
  sidebarLimit: 30,
  hideDecor: true,
};

const CHECKBOXES = [
  "enabled",
  "reduceEffects",
  "trimHistory",
  "limitSidebar",
  "hideDecor",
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

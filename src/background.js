// Service worker: defaults on install, Alt+Shift+Y toggle, "OFF" badge.
const DEFAULTS = { enabled: true, cinema: true, heroPreview: true, watchFocus: true, hideShortVideos: true, hideWatched: true };

async function getSettings() {
  const { yf_settings: s } = await chrome.storage.local.get('yf_settings');
  return { ...DEFAULTS, ...(s || {}) };
}

async function paintBadge() {
  const s = await getSettings();
  await chrome.action.setBadgeText({ text: s.enabled ? '' : 'OFF' });
  await chrome.action.setBadgeBackgroundColor({ color: '#555555' });
}

chrome.runtime.onInstalled.addListener(async () => {
  const s = await getSettings();
  await chrome.storage.local.set({ yf_settings: s });
  paintBadge();
});

chrome.runtime.onStartup.addListener(paintBadge);

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'toggle-youflix') return;
  const s = await getSettings();
  await chrome.storage.local.set({ yf_settings: { ...s, enabled: !s.enabled } });
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.yf_settings) paintBadge();
});

const DEFAULTS = { enabled: true, cinema: true, heroPreview: true, watchFocus: true, hideShortVideos: true, hideWatched: true };
const $ = (s) => document.querySelector(s);

async function load() {
  const got = await chrome.storage.local.get(['yf_settings', 'yf_progress', 'yf_feedback', 'yf_mylist']);
  const s = { ...DEFAULTS, ...(got.yf_settings || {}) };
  $('#enabled').checked = s.enabled;
  document.querySelectorAll('[data-key]').forEach((el) => { el.checked = !!s[el.dataset.key]; });
  paint(s.enabled);
  $('#s-progress').textContent = Object.keys(got.yf_progress || {}).length;
  $('#s-feedback').textContent = Object.keys(got.yf_feedback || {}).length;
  $('#s-list').textContent = Object.keys(got.yf_mylist || {}).length;
}

function paint(on) {
  document.body.classList.toggle('disabled', !on);
  const st = $('#status');
  st.textContent = on ? 'Youflix is on. YouTube looks like Youflix.' : 'Off. You\'re seeing classic YouTube.';
  st.classList.toggle('off', !on);
}

async function setSetting(key, value) {
  const got = await chrome.storage.local.get('yf_settings');
  const s = { ...DEFAULTS, ...(got.yf_settings || {}), [key]: value };
  await chrome.storage.local.set({ yf_settings: s });
}

$('#enabled').addEventListener('change', (e) => { setSetting('enabled', e.target.checked); paint(e.target.checked); });
document.querySelectorAll('[data-key]').forEach((el) => el.addEventListener('change', () => setSetting(el.dataset.key, el.checked)));

$('#open').addEventListener('click', async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab && tab.url && tab.url.startsWith('https://www.youtube.com/')) chrome.tabs.update(tab.id, { url: 'https://www.youtube.com/' });
  else chrome.tabs.create({ url: 'https://www.youtube.com/' });
  window.close();
});

$('#reset').addEventListener('click', async () => {
  if (!confirm('Forget your thumbs, clicks and hidden channels? Watch progress and My List are kept.')) return;
  const all = await chrome.storage.local.get(null);
  const cacheKeys = Object.keys(all).filter((k) => k.startsWith('yfc:'));
  await chrome.storage.local.remove(['yf_feedback', 'yf_blocked', 'yf_clicks', 'yf_impr', ...cacheKeys]);
  load();
});

load();

const DEFAULTS = { enabled: true, cinema: true, heroPreview: true, watchFocus: true, hideShortVideos: true, hideWatched: true };
const $ = (s) => document.querySelector(s);

// Taste, progress and My List are kept per YouTube profile (see store.js); the
// popup shows and resets the profile last opened on youtube.com.
const SUFFIX = { progress: 'progress', feedback: 'feedback', mylist: 'mylist', blocked: 'blocked', clicks: 'clicks', impr: 'impr' };
let active = null;
const key = (name) => `yfp:${active.pid}:${SUFFIX[name]}`;

async function load() {
  const base = await chrome.storage.local.get(['yf_settings', 'yf_active', 'yf_profiles']);
  const s = { ...DEFAULTS, ...(base.yf_settings || {}) };
  $('#enabled').checked = s.enabled;
  document.querySelectorAll('[data-key]').forEach((el) => { el.checked = !!s[el.dataset.key]; });
  paint(s.enabled);
  active = base.yf_active || null;
  const who = $('#profile');
  if (!active) {
    who.textContent = 'Open YouTube once to start your profile.';
    $('#reset').disabled = true;
    return;
  }
  const known = (base.yf_profiles || {})[active.pid];
  const name = known && known.name ? known.name : (active.signedIn ? 'your YouTube profile' : 'Guest (signed out)');
  who.textContent = '';
  who.append('Stats and reset below are for ', Object.assign(document.createElement('b'), { textContent: name }), '.');
  const got = await chrome.storage.local.get([key('progress'), key('feedback'), key('mylist')]);
  $('#s-progress').textContent = Object.keys(got[key('progress')] || {}).length;
  $('#s-feedback').textContent = Object.keys(got[key('feedback')] || {}).length;
  $('#s-list').textContent = Object.keys(got[key('mylist')] || {}).length;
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
  if (!active) return;
  if (!confirm('Forget this profile\'s thumbs, clicks and hidden channels? Watch progress and My List are kept.')) return;
  const all = await chrome.storage.local.get(null);
  const cacheKeys = Object.keys(all).filter((k) => k.startsWith(`yfc2:${active.pid}:`));
  await chrome.storage.local.remove([key('feedback'), key('blocked'), key('clicks'), key('impr'), ...cacheKeys]);
  load();
});

load();

// Persistent state in chrome.storage.local, mirrored in memory.
// Map-shaped keys are merged (newest `at` wins) when another tab writes them.
(() => {
  const YF = window.YF;

  const DEFAULT_SETTINGS = {
    enabled: true,
    heroPreview: true,   // muted billboard preview on Home
    cinema: true,        // Netflix-style full-window player on watch pages
    watchFocus: true,    // hide related sidebar + end-screen wall on watch pages
    hideShortVideos: true, // treat anything <= 60s as a Short
    hideWatched: true,   // keep finished videos out of recommendation rows
    subsGroup: 'foryou', // Subscriptions view: foryou | day | week | month | channel
    subsUnwatched: false, // Subscriptions: only show what you haven't watched
    musicView: 'listen', // Music tab section: listen | charts | browse
  };

  // Settings are shared by every profile on this browser. Everything that shapes
  // recommendations (thumbs, progress, My List, hidden channels...) and the feed
  // cache belong to one profile: the YouTube account or channel you're signed in
  // as, keyed by a hash of YouTube's DATASYNC_ID. Signed out you're "guest".
  const SETTINGS_KEY = 'yf_settings';
  const SUFFIX = {
    progress: 'progress',   // id -> {id,title,channel,channelId,thumb,t,d,at,keywords,live}
    feedback: 'feedback',   // id -> {v:+1|-1|+2, at, meta}
    blocked: 'blocked',     // channelKey -> {name, at}
    clicks: 'clicks',       // id -> {at, meta}
    impr: 'impr',           // id -> {n, at}
    mylist: 'mylist',       // id -> {at, meta}
    hiddenCW: 'hidden_cw',  // id -> at
    dismissed: 'dismissed', // id -> at ("Not interested": never show this video again)
    mrecent: 'mrecent',     // id -> {at, meta} songs played from the Music tab
  };
  // Before 1.2.1 these lived unscoped as yf_<suffix>; the first signed-in profile
  // to load inherits them.
  const LEGACY = Object.fromEntries(Object.entries(SUFFIX).map(([k, v]) => [k, `yf_${v}`]));
  const MAP_KEYS = Object.keys(SUFFIX);
  const TASTE_KEYS = ['feedback', 'blocked', 'clicks', 'impr'];
  const CAPS = { progress: 400, feedback: 1500, blocked: 500, clicks: 800, impr: 4000, mylist: 300, hiddenCW: 400, dismissed: 1500, mrecent: 60 };

  const profile = { pid: 'guest', signedIn: false };
  const keyOf = (name) => (name === 'settings' ? SETTINGS_KEY : `yfp:${profile.pid}:${SUFFIX[name]}`);
  const cachePrefix = () => `yfc2:${profile.pid}:`;

  const state = { settings: { ...DEFAULT_SETTINGS } };
  MAP_KEYS.forEach((k) => (state[k] = {}));
  const listeners = new Set();
  let loaded = null;

  const alive = () => {
    try { return !!(chrome && chrome.runtime && chrome.runtime.id); } catch { return false; }
  };

  // FNV-1a, 2x32 bits: short, stable, and keeps the raw account id out of key names.
  function hash(str) {
    let a = 0x811c9dc5, b = 0x01000193 ^ 0x5bd1e995;
    for (let i = 0; i < str.length; i++) {
      const c = str.charCodeAt(i);
      a = Math.imul(a ^ c, 0x01000193) >>> 0;
      b = Math.imul(b ^ c, 0x5bd1e995) >>> 0;
    }
    return a.toString(36) + b.toString(36);
  }

  // Who is signed in on this page. Every profile switch reloads the page, so this
  // is fixed for the life of the content script.
  async function whoAmI() {
    let last = null;
    try { last = localStorage.getItem('youflix:pid'); } catch {}
    try {
      const c = await YF.api.bridge('config', {}, 8000);
      const id = c.loggedIn ? (c.datasyncId || `s${c.sessionIndex ?? ''}|${c.delegatedId || ''}`) : '';
      const pid = id ? `p${hash(id)}` : 'guest';
      try { localStorage.setItem('youflix:pid', pid); } catch {}
      return { pid, signedIn: !!id };
    } catch {
      // YouTube's config never showed up: assume whoever was here last.
      return { pid: last || 'guest', signedIn: !!last && last !== 'guest' };
    }
  }

  async function migrateLegacy(got) {
    if (!profile.signedIn || got.yf_legacy_owner) return;
    const legacyKeys = Object.values(LEGACY);
    const old = await chrome.storage.local.get(legacyKeys);
    const all = await chrome.storage.local.get(null);
    const oldCache = Object.keys(all).filter((k) => k.startsWith('yfc:'));
    const carry = {};
    for (const name of MAP_KEYS) {
      const v = old[LEGACY[name]];
      if (v && Object.keys(v).length && !got[keyOf(name)]) carry[keyOf(name)] = v;
    }
    await chrome.storage.local.set({ ...carry, yf_legacy_owner: profile.pid });
    await chrome.storage.local.remove([...legacyKeys, ...oldCache]);
    for (const k in carry) got[k] = carry[k];
  }

  // Cached YouTube responses expire within a day; drop old ones (every profile's)
  // at most once a day so storage doesn't grow with each profile and search.
  async function sweepCache() {
    try {
      const last = Number(localStorage.getItem('youflix:swept') || 0);
      if (Date.now() - last < 864e5) return;
      localStorage.setItem('youflix:swept', String(Date.now()));
    } catch { return; }
    const all = await chrome.storage.local.get(null);
    const stale = Object.keys(all).filter((k) => k.startsWith('yfc2:') && !(all[k] && Date.now() - all[k].at < 2 * 864e5));
    if (stale.length) await chrome.storage.local.remove(stale);
  }

  async function load() {
    if (loaded) return loaded;
    loaded = (async () => {
      if (!alive()) return state;
      const s = await chrome.storage.local.get(SETTINGS_KEY);
      state.settings = { ...DEFAULT_SETTINGS, ...(s[SETTINGS_KEY] || {}) };
      try { localStorage.setItem('youflix:on', state.settings.enabled ? '1' : '0'); } catch {}
      Object.assign(profile, await whoAmI());
      const got = await chrome.storage.local.get([...MAP_KEYS.map(keyOf), 'yf_legacy_owner']);
      try { await migrateLegacy(got); } catch (e) { console.warn('[youflix] migration skipped', e); }
      MAP_KEYS.forEach((k) => (state[k] = got[keyOf(k)] || {}));
      chrome.storage.onChanged.addListener(onChanged);
      chrome.storage.local.set({ yf_active: { pid: profile.pid, signedIn: profile.signedIn, at: Date.now() } }).catch(() => {});
      sweepCache().catch(() => {});
      return state;
    })();
    return loaded;
  }

  // Remember a display name for this profile (for the toolbar popup).
  async function nameProfile(acct) {
    if (!alive()) return;
    const name = profile.signedIn ? (acct && acct.name) || '' : 'Guest';
    if (!name) return;
    const { yf_profiles: all = {} } = await chrome.storage.local.get('yf_profiles');
    const prev = all[profile.pid] || {};
    if (prev.name === name && prev.photo === ((acct && acct.photo) || null)) return;
    all[profile.pid] = { name, photo: (acct && acct.photo) || null, at: Date.now() };
    await chrome.storage.local.set({ yf_profiles: all });
  }

  function onChanged(changes, area) {
    if (area !== 'local') return;
    const touched = [];
    for (const name of ['settings', ...MAP_KEYS]) {
      const ch = changes[keyOf(name)];
      if (!ch) continue;
      if (name === 'settings') {
        state.settings = { ...DEFAULT_SETTINGS, ...(ch.newValue || {}) };
        try { localStorage.setItem('youflix:on', state.settings.enabled ? '1' : '0'); } catch {}
      } else if (!ch.newValue) {
        state[name] = {}; // cleared (e.g. "Reset" in the popup)
      } else {
        const mine = state[name];
        const theirs = ch.newValue;
        // Drop entries the other writer removed, unless ours is newer.
        for (const id in mine) if (!(id in theirs) && !(pending[name])) delete mine[id];
        for (const id in theirs) {
          const a = mine[id], b = theirs[id];
          if (!a || stamp(b) >= stamp(a)) mine[id] = b;
        }
      }
      touched.push(name);
    }
    if (touched.length) listeners.forEach((fn) => { try { fn(touched); } catch (e) { console.error(e); } });
  }

  const stamp = (v) => (v && typeof v === 'object' ? v.at || 0 : Number(v) || 0);

  // Debounced writes per key
  const pending = {};
  function save(name, delay = 400) {
    clearTimeout(pending[name]);
    pending[name] = setTimeout(async () => {
      pending[name] = null;
      if (!alive()) return;
      if (name !== 'settings') await load(); // never write before we know whose data it is
      const val = name === 'settings' ? state.settings : prune(name, state[name]);
      state[name] = val;
      chrome.storage.local.set({ [keyOf(name)]: val }).catch(() => {});
    }, delay);
  }

  function prune(name, map) {
    const cap = CAPS[name];
    const ids = Object.keys(map);
    if (!cap || ids.length <= cap) return map;
    ids.sort((a, b) => stamp(map[b]) - stamp(map[a]));
    const out = {};
    ids.slice(0, cap).forEach((id) => (out[id] = map[id]));
    return out;
  }

  function slim(v) {
    return {
      id: v.id, title: v.title, channel: v.channel, channelId: v.channelId || null,
      thumb: v.thumb || null, duration: v.duration || null, views: v.views ?? null,
      ageDays: v.ageDays ?? null, avatar: v.avatar || null,
    };
  }

  // ---------- typed helpers ----------
  const api = {
    DEFAULT_SETTINGS,
    load,
    state,
    profile: () => ({ ...profile }),
    nameProfile,
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    settings: () => state.settings,
    setSetting(k, v) { state.settings[k] = v; save('settings', 0); },
    slim,

    recordProgress(entry) {
      const prev = state.progress[entry.id];
      state.progress[entry.id] = { ...(prev || {}), ...entry, at: Date.now() };
      save('progress', 1500);
    },
    progressOf: (id) => state.progress[id] || null,

    setFeedback(v, value) {
      if (!value) delete state.feedback[v.id];
      else state.feedback[v.id] = { v: value, at: Date.now(), meta: slim(v) };
      save('feedback');
    },
    feedbackOf: (id) => (state.feedback[id] ? state.feedback[id].v : 0),

    blockChannel(key, name) { state.blocked[key] = { name, at: Date.now() }; save('blocked'); },
    unblockChannel(key) { delete state.blocked[key]; save('blocked'); },

    recordClick(v) { state.clicks[v.id] = { at: Date.now(), meta: slim(v) }; save('clicks'); },

    recordImpressions(ids) {
      const now = Date.now();
      for (const id of ids) {
        const e = state.impr[id];
        // Count at most one impression per item per 30 minutes.
        if (e && now - e.at < 30 * 60e3) continue;
        state.impr[id] = { n: (e ? e.n : 0) + 1, at: now };
      }
      save('impr', 2000);
    },

    toggleMyList(v) {
      if (state.mylist[v.id]) delete state.mylist[v.id];
      else state.mylist[v.id] = { at: Date.now(), meta: slim(v) };
      save('mylist', 0);
      return !!state.mylist[v.id];
    },
    inMyList: (id) => !!state.mylist[id],

    hideFromContinue(id) { state.hiddenCW[id] = Date.now(); save('hiddenCW', 0); },

    // "Mark as watched": record it as finished (so it leaves Continue Watching
    // and stops being recommended) without having to sit through it.
    markWatched(v) {
      const prev = state.progress[v.id] || {};
      const d = Math.max(1, Math.floor(v.duration || prev.d || 1));
      state.progress[v.id] = {
        ...prev, id: v.id, title: v.title || prev.title, channel: v.channel || prev.channel,
        channelId: v.channelId || prev.channelId || null, thumb: v.thumb || prev.thumb || null,
        t: d, d, at: Date.now(), done: true,
      };
      state.hiddenCW[v.id] = Date.now();
      save('progress', 0);
      save('hiddenCW', 0);
    },
    isWatched(id) {
      const p = state.progress[id];
      return !!(p && p.d && p.t / p.d > 0.9);
    },

    dismiss(id) { state.dismissed[id] = Date.now(); save('dismissed', 0); },
    undismiss(id) { delete state.dismissed[id]; save('dismissed', 0); },

    recordMusicPlay(t) {
      if (!t || !t.id) return;
      state.mrecent[t.id] = { at: Date.now(), meta: t };
      save('mrecent', 0);
    },

    async resetTaste() {
      TASTE_KEYS.forEach((k) => (state[k] = {}));
      if (alive()) await chrome.storage.local.remove(TASTE_KEYS.map(keyOf));
      await api.cacheClear();
    },

    // ---------- response cache (separate storage keys, per profile) ----------
    async cacheGet(key, maxAgeMs) {
      if (!alive()) return null;
      await load();
      const k = cachePrefix() + key;
      const got = await chrome.storage.local.get(k);
      const e = got[k];
      if (!e || Date.now() - e.at > maxAgeMs) return null;
      return e.data;
    },
    async cacheSet(key, data) {
      if (!alive()) return;
      await load();
      try { await chrome.storage.local.set({ [cachePrefix() + key]: { at: Date.now(), data } }); } catch {}
    },
    async cacheDel(...keys) {
      if (!alive()) return;
      await load();
      try { await chrome.storage.local.remove(keys.map((k) => cachePrefix() + k)); } catch {}
    },
    async cacheClear() {
      if (!alive()) return;
      await load();
      const all = await chrome.storage.local.get(null);
      const ks = Object.keys(all).filter((k) => k.startsWith(cachePrefix()));
      if (ks.length) await chrome.storage.local.remove(ks);
    },
  };

  YF.store = api;
})();

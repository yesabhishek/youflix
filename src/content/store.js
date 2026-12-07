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

  const KEYS = {
    settings: 'yf_settings',
    progress: 'yf_progress',   // id -> {id,title,channel,channelId,thumb,t,d,at,keywords,live}
    feedback: 'yf_feedback',   // id -> {v:+1|-1, at, meta}
    blocked: 'yf_blocked',     // channelKey -> {name, at}
    clicks: 'yf_clicks',       // id -> {at, meta}
    impr: 'yf_impr',           // id -> {n, at}
    mylist: 'yf_mylist',       // id -> {at, meta}
    hiddenCW: 'yf_hidden_cw',  // id -> at
    dismissed: 'yf_dismissed', // id -> at ("Not interested": never show this video again)
    mrecent: 'yf_mrecent',     // id -> {at, meta} songs played from the Music tab
  };
  const MAP_KEYS = ['progress', 'feedback', 'blocked', 'clicks', 'impr', 'mylist', 'hiddenCW', 'dismissed', 'mrecent'];
  const CAPS = { progress: 400, feedback: 1500, blocked: 500, clicks: 800, impr: 4000, mylist: 300, hiddenCW: 400, dismissed: 1500, mrecent: 60 };

  const state = { settings: { ...DEFAULT_SETTINGS } };
  MAP_KEYS.forEach((k) => (state[k] = {}));
  const listeners = new Set();
  let loaded = null;

  const alive = () => {
    try { return !!(chrome && chrome.runtime && chrome.runtime.id); } catch { return false; }
  };

  async function load() {
    if (loaded) return loaded;
    loaded = (async () => {
      if (!alive()) return state;
      const got = await chrome.storage.local.get(Object.values(KEYS));
      state.settings = { ...DEFAULT_SETTINGS, ...(got[KEYS.settings] || {}) };
      MAP_KEYS.forEach((k) => (state[k] = got[KEYS[k]] || {}));
      try { localStorage.setItem('youflix:on', state.settings.enabled ? '1' : '0'); } catch {}
      chrome.storage.onChanged.addListener(onChanged);
      return state;
    })();
    return loaded;
  }

  function onChanged(changes, area) {
    if (area !== 'local') return;
    const touched = [];
    for (const name in KEYS) {
      const ch = changes[KEYS[name]];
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
    pending[name] = setTimeout(() => {
      pending[name] = null;
      if (!alive()) return;
      const val = name === 'settings' ? state.settings : prune(name, state[name]);
      state[name] = val;
      chrome.storage.local.set({ [KEYS[name]]: val }).catch(() => {});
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
      ['feedback', 'blocked', 'clicks', 'impr'].forEach((k) => (state[k] = {}));
      if (alive()) await chrome.storage.local.remove([KEYS.feedback, KEYS.blocked, KEYS.clicks, KEYS.impr]);
      await api.cacheClear();
    },

    // ---------- response cache (separate storage keys) ----------
    async cacheGet(key, maxAgeMs) {
      if (!alive()) return null;
      const k = `yfc:${key}`;
      const got = await chrome.storage.local.get(k);
      const e = got[k];
      if (!e || Date.now() - e.at > maxAgeMs) return null;
      return e.data;
    },
    async cacheSet(key, data) {
      if (!alive()) return;
      try { await chrome.storage.local.set({ [`yfc:${key}`]: { at: Date.now(), data } }); } catch {}
    },
    async cacheDel(...keys) {
      if (!alive()) return;
      try { await chrome.storage.local.remove(keys.map((k) => `yfc:${k}`)); } catch {}
    },
    async cacheClear() {
      if (!alive()) return;
      const all = await chrome.storage.local.get(null);
      const ks = Object.keys(all).filter((k) => k.startsWith('yfc:'));
      if (ks.length) await chrome.storage.local.remove(ks);
    },
  };

  YF.store = api;
})();

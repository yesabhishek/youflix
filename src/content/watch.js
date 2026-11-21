// Watch page: records progress (for Continue Watching and the taste profile)
// and, in focus mode, replaces YouTube's sidebar with a ranked "More Like This".
(() => {
  const YF = window.YF;
  const U = YF.util;
  const { h } = U;

  let timer = null;
  let meta = null;
  let curVid = null;
  let lastT = -1;
  let upnextEl = null;
  let upnextFor = null;
  const hooked = new WeakSet();

  const vidFromUrl = () => {
    try { return new URL(location.href).searchParams.get('v'); } catch { return null; }
  };
  const videoEl = () => document.querySelector('#movie_player video.html5-main-video') || document.querySelector('#movie_player video');

  function save(vid, t, d) {
    if (!meta || meta.videoId !== vid) return;
    YF.store.recordProgress({
      id: vid,
      title: meta.title,
      channel: meta.author,
      channelId: meta.channelId || null,
      thumb: U.thumbFor(vid, 'hq720'),
      t: Math.floor(t),
      d: Math.floor(d),
      keywords: (meta.keywords || []).slice(0, 12),
      live: false,
    });
  }

  async function tick() {
    const vid = vidFromUrl();
    if (!vid) return;
    if (vid !== curVid) { curVid = vid; meta = null; lastT = -1; }
    renderUpNext(vid);

    const player = document.getElementById('movie_player');
    if (player && player.classList.contains('ad-showing')) return;
    const video = videoEl();
    if (!video || !Number.isFinite(video.duration) || video.duration <= 0) return;

    if (!meta || meta.videoId !== vid) {
      try {
        const m = await YF.api.playerInfo();
        if (m && m.videoId === vid) meta = m;
      } catch { /* bridge busy; retry next tick */ }
      if (!meta) return;
    }
    if (meta.isLive) return;
    // During pre-roll the <video> reports the ad's length.
    if (meta.lengthSeconds && Math.abs(video.duration - meta.lengthSeconds) > 3) return;

    if (!hooked.has(video)) {
      hooked.add(video);
      video.addEventListener('ended', () => {
        const v = vidFromUrl();
        if (v && meta && meta.videoId === v && !document.getElementById('movie_player')?.classList.contains('ad-showing')) save(v, video.duration, video.duration);
      });
    }

    const t = video.currentTime;
    if (t < 3 || Math.abs(t - lastT) < 1.5) return; // paused or barely moved
    lastT = t;
    save(vid, t, video.duration);
  }

  // ---------- related videos, ranked by the engine (shared with cinema) ----------
  const relCache = new Map();
  function relatedFor(id) {
    if (!relCache.has(id)) {
      const pr = YF.api.related(id).then((r) => ({
        ...r,
        picks: YF.engine.pick(YF.app.score(r.items.filter((v) => !v.live)), 16, { perChannel: 3 }),
      }));
      pr.catch(() => relCache.delete(id));
      relCache.set(id, pr);
      if (relCache.size > 24) relCache.delete(relCache.keys().next().value);
    }
    return relCache.get(id);
  }

  // ---------- ranked "More Like This" column ----------
  function removeUpNext() {
    if (upnextEl) upnextEl.remove();
    upnextEl = null;
    upnextFor = null;
  }

  function upNextItem(v) {
    return h('div', { class: 'yf-un-item', onclick: () => YF.actions.play(v, { source: 'upnext' }) },
      h('div', { class: 'yf-un-thumb' },
        h('img', { src: v.thumb || U.thumbFor(v.id, 'mqdefault'), alt: '', loading: 'lazy' }),
        v.live ? h('span', { class: 'yf-dur', style: { background: '#c00' } }, 'LIVE') : v.duration ? h('span', { class: 'yf-dur' }, U.fmtClock(v.duration)) : null),
      h('div', { class: 'yf-un-body' },
        h('div', { class: 'yf-un-title' }, v.title),
        h('div', null, v.channel || ''),
        h('div', null,
          v._match ? h('span', { class: 'yf-match' }, `${v._match}% Match`) : null,
          v.views != null ? `  ·  ${U.fmtCount(v.views)} views` : '')));
  }

  async function renderUpNext(vid) {
    if (!YF.store.settings().watchFocus) return removeUpNext();
    const host = document.querySelector('ytd-watch-flexy #secondary-inner') || document.querySelector('ytd-watch-flexy #secondary');
    if (!host) return;
    if (upnextFor === vid && upnextEl && upnextEl.isConnected) return;
    if (upnextFor === vid && upnextEl) { host.prepend(upnextEl); return; } // YouTube re-rendered the column
    upnextFor = vid;
    if (!upnextEl) upnextEl = h('div', { id: 'yf-upnext' });
    upnextEl.replaceChildren(h('h3', null, 'More Like This'), h('div', { style: { color: '#aaa', fontSize: '13px' } }, 'Finding picks for you…'));
    host.prepend(upnextEl);
    try {
      const r = await relatedFor(vid);
      if (upnextFor !== vid) return;
      const list = r.picks;
      upnextEl.replaceChildren(h('h3', null, 'More Like This'), ...list.map(upNextItem));
    } catch {
      if (upnextFor === vid) upnextEl.replaceChildren(h('h3', null, 'More Like This'), h('div', { style: { color: '#aaa', fontSize: '13px' } }, 'Couldn\'t load recommendations.'));
    }
  }

  YF.watch = {
    enter() {
      if (timer) return;
      tick();
      timer = setInterval(tick, 3000);
    },
    exit() {
      if (!timer) return;
      clearInterval(timer);
      timer = null;
      removeUpNext();
      curVid = null;
      meta = null;
    },
    refresh() { if (timer) { removeUpNext(); tick(); } },
    relatedFor,
  };
})();

// Music: a quiet, minimal music app over YouTube Music, inside Youflix.
//
// Data comes from YouTube Music's InnerTube API (WEB_REMIX client) on
// www.youtube.com: charts by country, new releases, moods & genres, playlists
// and albums. Playback goes through the cinema player using YouTube's own
// playlist queue, and the queue is remembered so the player can show "Up next".
(() => {
  const YF = window.YF;
  const U = YF.util;
  const { h, icon } = U;
  const MIN = 60e3;
  const QUEUE_KEY = 'youflix:queue';
  const GLOBAL = 'ZZ';

  // ---------------- data ----------------
  async function call(body, anon = false, endpoint = 'browse') {
    try {
      const text = await YF.api.bridge('innertube', { endpoint, body, client: 'WEB_REMIX', anon });
      return JSON.parse(text);
    } catch (e) {
      if (!anon) return call(body, true, endpoint); // a signed-in request was refused: use public data
      throw e;
    }
  }

  // YouTube Music search filters (protobuf "params"): songs, albums, artists.
  const SEARCH = {
    songs: 'EgWKAQIIAWoKEAkQBRAKEAMQBA%3D%3D',
    albums: 'EgWKAQIYAWoKEAkQBRAKEAMQBA%3D%3D',
    artists: 'EgWKAQIgAWoKEAkQBRAKEAMQBA%3D%3D',
  };
  async function searchKind(q, kind) {
    const j = await call({ query: q, params: SEARCH[kind] }, false, 'search');
    const out = [];
    for (const sh of shelves(j)) for (const it of sh.items) if (!out.some((x) => (x.id || x.browseId) === (it.id || it.browseId))) out.push(it);
    return out;
  }

  async function cached(key, ttl, fn) {
    const hit = await YF.store.cacheGet(key, ttl);
    if (hit) return hit;
    const fresh = await fn();
    YF.store.cacheSet(key, fresh);
    return fresh;
  }

  let configP = null;
  const config = () => (configP ||= YF.api.bridge('config', {}, 8000).catch(() => ({ gl: '', hl: 'en', loggedIn: false })));

  function deep(node, key, depth = 0) {
    if (!node || typeof node !== 'object' || depth > 16) return undefined;
    if (Array.isArray(node)) {
      for (const n of node) { const r = deep(n, key, depth + 1); if (r !== undefined) return r; }
      return undefined;
    }
    if (key in node) return node[key];
    for (const k in node) { const r = deep(node[k], key, depth + 1); if (r !== undefined) return r; }
    return undefined;
  }

  function bestThumb(list) {
    if (!Array.isArray(list) || !list.length) return null;
    let best = list[0];
    for (const t of list) if ((t.width || 0) > (best.width || 0)) best = t;
    return best.url || null;
  }

  // Square cover art at a given size (googleusercontent URLs accept =wN-hN).
  function sized(url, px) {
    if (!url) return url;
    if (/googleusercontent\.com|ggpht\.com/.test(url)) return url.replace(/=w\d+-h\d+[^&?#]*$/, `=w${px}-h${px}-l90-rj`);
    return url;
  }

  const pageType = (nav) => (nav && nav.browseEndpoint && nav.browseEndpoint.browseEndpointContextSupportedConfigs
    && nav.browseEndpoint.browseEndpointContextSupportedConfigs.browseEndpointContextMusicConfig
    && nav.browseEndpoint.browseEndpointContextSupportedConfigs.browseEndpointContextMusicConfig.pageType) || '';

  function parseTwoRow(r) {
    const nav = r.navigationEndpoint || {};
    const title = U.txt(r.title);
    const subtitle = U.txt(r.subtitle);
    const thumb = bestThumb(deep(r.thumbnailRenderer, 'thumbnails'));
    if (nav.watchEndpoint && nav.watchEndpoint.videoId) {
      const parts = subtitle.split(' • ');
      const chRun = ((r.subtitle && r.subtitle.runs) || []).find((x) => x.navigationEndpoint && x.navigationEndpoint.browseEndpoint);
      const id = nav.watchEndpoint.videoId;
      return {
        kind: 'video', id, title, channel: parts[0] || '', thumb: U.thumbFor(id, 'hq720'),
        channelId: chRun ? chRun.navigationEndpoint.browseEndpoint.browseId : null,
        views: U.parseCount(parts.find((p) => /view/i.test(p))), duration: null, ageDays: null,
        live: false, progress: null, avatar: null, anim: null, desc: '',
      };
    }
    const be = nav.browseEndpoint;
    if (!be) return null;
    const pt = pageType(nav);
    const kind = /ALBUM/.test(pt) ? 'album' : /ARTIST/.test(pt) ? 'artist' : 'playlist';
    return { kind, browseId: be.browseId, title, subtitle, thumb };
  }

  const TRENDS = { ARROW_DROP_UP: 'up', ARROW_DROP_DOWN: 'down', ARROW_CHART_NEUTRAL: 'same' };

  function parseListItem(r) {
    const cols = (r.flexColumns || []).map((c) => (c.musicResponsiveListItemFlexColumnRenderer || {}).text || {});
    const fixed = (r.fixedColumns || []).map((c) => U.txt((c.musicResponsiveListItemFixedColumnRenderer || {}).text));
    const idx = r.customIndexColumn && r.customIndexColumn.musicCustomIndexColumnRenderer;
    const rank = idx ? parseInt(U.txt(idx.text), 10) || null : null;
    const trend = idx ? TRENDS[(idx.icon || {}).iconType] || 'new' : null;
    const thumb = bestThumb(deep(r.thumbnail, 'thumbnails'));
    const nav = r.navigationEndpoint;
    if (nav && nav.browseEndpoint && /ARTIST/.test(pageType(nav))) {
      return { kind: 'artist', browseId: nav.browseEndpoint.browseId, title: U.txt(cols[0]), subtitle: U.txt(cols[1]), thumb, rank, trend };
    }
    if (nav && nav.browseEndpoint && /ALBUM|PLAYLIST/.test(pageType(nav))) {
      return { kind: /ALBUM/.test(pageType(nav)) ? 'album' : 'playlist', browseId: nav.browseEndpoint.browseId, title: U.txt(cols[0]), subtitle: U.txt(cols[1]), thumb };
    }
    const watch = deep(r.overlay, 'watchEndpoint') || deep(cols[0], 'watchEndpoint');
    const id = (r.playlistItemData && r.playlistItemData.videoId) || (watch && watch.videoId);
    if (!id) return null;
    const runs = (cols[1] && cols[1].runs) || [];
    const artistRun = runs.find((x) => x.navigationEndpoint && x.navigationEndpoint.browseEndpoint && /ARTIST|CHANNEL/.test(pageType(x.navigationEndpoint) || 'CHANNEL'));
    // Search rows pack "Artist • Album • 3:22" into one column.
    const segs = U.txt(cols[1]).split(' • ');
    const clock = segs.length > 1 && /^\d+:\d{2}(:\d{2})?$/.test(segs[segs.length - 1]) ? segs.pop() : null;
    return {
      kind: 'track', id,
      title: U.txt(cols[0]),
      artist: segs[0] || '',
      artistId: artistRun ? artistRun.navigationEndpoint.browseEndpoint.browseId : null,
      album: segs.length > 1 ? segs[segs.length - 1] : '',
      extra: U.txt(cols[2]),
      duration: U.parseDuration(fixed[0] || clock),
      thumb, rank, trend,
      unavailable: r.musicItemRendererDisplayPolicy === 'MUSIC_ITEM_RENDERER_DISPLAY_POLICY_GREY_OUT',
    };
  }

  function argb(n) {
    if (n == null) return null;
    const v = Number(n) >>> 0;
    return `#${(v & 0xffffff).toString(16).padStart(6, '0')}`;
  }

  function parseNavButton(r) {
    const be = r.clickCommand && r.clickCommand.browseEndpoint;
    if (!be) return null;
    return { kind: 'mood', title: U.txt(r.buttonText), color: argb(r.solid && r.solid.leftStripeColor) || '#e50914', browseId: be.browseId, params: be.params };
  }

  function parseAny(it) {
    if (it.musicTwoRowItemRenderer) return parseTwoRow(it.musicTwoRowItemRenderer);
    if (it.musicResponsiveListItemRenderer) return parseListItem(it.musicResponsiveListItemRenderer);
    if (it.musicNavigationButtonRenderer) return parseNavButton(it.musicNavigationButtonRenderer);
    return null;
  }

  // Every carousel / grid / list shelf in a response, with parsed items.
  function shelves(json) {
    const out = [];
    (function walk(node, depth) {
      if (!node || typeof node !== 'object' || depth > 40) return;
      if (Array.isArray(node)) { node.forEach((n) => walk(n, depth + 1)); return; }
      for (const k in node) {
        if (k === 'frameworkUpdates' || k === 'header' && depth < 3) continue;
        const v = node[k];
        if (k === 'musicCarouselShelfRenderer' || k === 'gridRenderer' || k === 'musicShelfRenderer' || k === 'musicPlaylistShelfRenderer') {
          const hdr = v.header && (v.header.musicCarouselShelfBasicHeaderRenderer || v.header.gridHeaderRenderer || v.header.musicImmersiveCarouselShelfBasicHeaderRenderer);
          const title = U.txt(hdr && hdr.title) || U.txt(v.title) || '';
          const items = (v.contents || v.items || []).map(parseAny).filter(Boolean);
          if (items.length) out.push({ title, items });
          continue;
        }
        if (v && typeof v === 'object') walk(v, depth + 1);
      }
    })(json, 0);
    return out;
  }

  const api = {
    home: () => cached('m:home', 20 * MIN, async () => shelves(await call({ browseId: 'FEmusic_home' }))),
    newReleases: () => cached('m:new', 30 * MIN, async () => shelves(await call({ browseId: 'FEmusic_new_releases' }))),
    moods: () => cached('m:moods', 6 * 60 * MIN, async () => shelves(await call({ browseId: 'FEmusic_moods_and_genres' }))),
    charts: (country) => cached(`m:charts:${country}`, 30 * MIN, async () => {
      const j = await call({ browseId: 'FEmusic_charts', formData: { selectedValues: [country] } });
      // Country names come from the menu; their codes from the form entities.
      const codes = {};
      const muts = deep(j.frameworkUpdates, 'mutations') || [];
      for (const m of muts) {
        const c = m.payload && m.payload.musicFormBooleanChoice;
        if (c && c.opaqueToken) codes[c.id] = c.opaqueToken;
      }
      const countries = [];
      (function walk(node, depth) {
        if (!node || typeof node !== 'object' || depth > 30) return;
        if (Array.isArray(node)) { node.forEach((n) => walk(n, depth + 1)); return; }
        for (const k in node) {
          const v = node[k];
          if (k === 'musicMultiSelectMenuItemRenderer') {
            const code = codes[v.formItemEntityKey];
            if (code && !countries.some((c) => c.code === code)) countries.push({ code, name: U.txt(v.title) });
          } else if (v && typeof v === 'object') walk(v, depth + 1);
        }
      })(j.contents || j, 0);
      return { shelves: shelves(j.contents || j), countries };
    }),
    mood: (params) => cached(`m:mood:${params}`, 60 * MIN, async () => {
      const j = await call({ browseId: 'FEmusic_moods_and_genres_category', params });
      const hdr = deep(j.header, 'title');
      return { title: U.txt(hdr), shelves: shelves(j.contents || j) };
    }),
    search: (q) => cached(`m:s:${q.toLowerCase()}`, 10 * MIN, async () => {
      const [songs, albums, artists] = await U.pool([
        () => searchKind(q, 'songs'), () => searchKind(q, 'albums'), () => searchKind(q, 'artists'),
      ], 3, null);
      return {
        songs: (songs || []).filter((x) => x.kind === 'track'),
        albums: (albums || []).filter((x) => x.kind === 'album' || x.kind === 'playlist'),
        artists: (artists || []).filter((x) => x.kind === 'artist'),
      };
    }),
    detail: (browseId) => cached(`m:d:${browseId}`, 15 * MIN, async () => {
      const j = await call({ browseId });
      const header = deep(j, 'musicResponsiveHeaderRenderer') || deep(j, 'musicDetailHeaderRenderer') || deep(j, 'musicImmersiveHeaderRenderer') || {};
      const cover = bestThumb(deep(header.thumbnail, 'thumbnails'));
      const subtitle = U.txt(header.subtitle);
      const strap = U.txt(header.straplineTextOne);
      const strapId = deep(header.straplineTextOne, 'browseId') || null;
      const descNode = header.description && (header.description.musicDescriptionShelfRenderer || header.description);
      const tracks = [];
      for (const s of shelves(j.contents || j)) for (const t of s.items) if (t.kind === 'track' && !tracks.some((x) => x.id === t.id)) tracks.push(t);
      // Album tracks carry no art or artist of their own.
      tracks.forEach((t) => {
        if (!t.thumb) t.thumb = cover;
        if (!t.artist && strap) { t.artist = strap; t.artistId = t.artistId || strapId; }
      });
      let playlistId = null;
      const wpe = [];
      (function walk(node, depth) {
        if (!node || typeof node !== 'object' || depth > 30) return;
        if (Array.isArray(node)) { node.forEach((n) => walk(n, depth + 1)); return; }
        for (const k in node) {
          if (k === 'watchPlaylistEndpoint' && node[k].playlistId) wpe.push(node[k].playlistId);
          else walk(node[k], depth + 1);
        }
      })(j.contents || j, 0);
      playlistId = wpe.find((p) => !/^RDAMPL/.test(p)) || (browseId.startsWith('VL') ? browseId.slice(2) : null);
      const isChart = tracks.some((t) => t.rank);
      return {
        browseId, playlistId, cover, isChart, tracks,
        title: U.txt(header.title),
        type: subtitle.split(' • ')[0] || (isChart ? 'Chart' : 'Playlist'),
        subtitle, artist: strap, artistId: strapId,
        stats: U.txt(header.secondSubtitle),
        desc: descNode ? U.txt(descNode.description) : '',
      };
    }),
  };

  // ---------------- playback ----------------
  const slimTrack = (t) => ({ id: t.id, title: t.title, artist: t.artist || '', artistId: t.artistId || null, thumb: t.thumb || null, duration: t.duration || null });
  const asVideo = (t) => ({ id: t.id, title: t.title, channel: t.artist || '', channelId: t.artistId || null, thumb: t.thumb || U.thumbFor(t.id, 'hq720'), duration: t.duration || null });

  function shuffled(list) {
    const a = list.slice();
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  }

  function saveQueue(q) {
    try { sessionStorage.setItem(QUEUE_KEY, JSON.stringify(q)); } catch {}
  }
  function readQueue() {
    try { return JSON.parse(sessionStorage.getItem(QUEUE_KEY) || 'null'); } catch { return null; }
  }

  // Play `tracks` starting at `start`. With a playlist id we hand YouTube its
  // own queue; otherwise (or when shuffling) YouTube builds one from the ids.
  function playQueue(tracks, start = 0, { title = '', listId = null, shuffle = false } = {}) {
    let list = tracks.filter((t) => t && t.id && !t.unavailable);
    if (!list.length) return;
    start = Math.max(0, list.indexOf(tracks[start]));
    if (shuffle) { list = shuffled(list); start = 0; }
    const first = list[start];
    const useList = !shuffle && listId;
    const queued = useList ? list : list.slice(start, start + 50);
    saveQueue({ title, listId: useList ? listId : null, tracks: queued.slice(0, 200).map(slimTrack), at: Date.now() });
    YF.store.recordMusicPlay(slimTrack(first));
    if (useList) {
      // v + list (no index): YouTube finds the song's own position in the playlist.
      YF.actions.play(asVideo(first), { source: 'music', list: listId });
    } else {
      YF.store.recordClick(asVideo(first));
      const root = YF.app.root;
      if (root && !root.hidden) root.classList.add('yf-leaving');
      location.assign(`/watch_videos?video_ids=${queued.map((t) => encodeURIComponent(t.id)).join(',')}`);
    }
  }

  async function playItem(item, { shuffle } = {}) {
    if (item.kind === 'video') { YF.actions.play(item, { source: 'music' }); return; }
    if (item.kind === 'track') { playQueue([item], 0, { title: item.title }); return; }
    if (item.kind === 'artist') { openItem(item); return; }
    try {
      const d = await api.detail(item.browseId);
      playQueue(d.tracks, 0, { title: d.title || item.title, listId: d.playlistId, shuffle });
    } catch (e) { YF.ui.toast('Couldn\'t load that playlist'); }
  }

  function openItem(item) {
    if (item.kind === 'artist') YF.actions.openChannel(item.browseId, item.title);
    else if (item.kind === 'mood') YF.app.show('mood', { params: item.params, title: item.title, color: item.color });
    else if (item.kind === 'video') YF.actions.play(item, { source: 'music' });
    else if (item.kind === 'track') playQueue([item], 0, { title: item.title });
    else YF.app.show('mdetail', { browseId: item.browseId, title: item.title, thumb: item.thumb });
  }


  // ---------------- components ----------------
  // Minimal by design: square art, quiet type, hairlines. No tinted heroes,
  // no Netflix rows; one accent colour for what you can act on.
  const pane = (cls, ...children) => h('div', { class: cls }, ...children);

  function trendMark(trend) {
    if (!trend || trend === 'same') return null;
    if (trend === 'up') return h('span', { class: 'ym-trend up', title: 'Moved up' }, '▲');
    if (trend === 'down') return h('span', { class: 'ym-trend down', title: 'Moved down' }, '▼');
    return h('span', { class: 'ym-trend new', title: 'New entry' }, 'New');
  }

  // A section with a horizontally scrolling track; arrows sit in the header.
  function shelf(title, children, { sub, cls, action } = {}) {
    const track = h('div', { class: `ym-track${cls ? ` ${cls}` : ''}` }, children);
    const prev = h('button', { class: 'ym-nav-btn', 'aria-label': 'Scroll left', onclick: () => track.scrollBy({ left: -track.clientWidth * 0.9, behavior: 'smooth' }) }, icon('left'));
    const next = h('button', { class: 'ym-nav-btn', 'aria-label': 'Scroll right', onclick: () => track.scrollBy({ left: track.clientWidth * 0.9, behavior: 'smooth' }) }, icon('right'));
    const update = () => {
      prev.disabled = track.scrollLeft < 8;
      next.disabled = track.scrollLeft + track.clientWidth >= track.scrollWidth - 8;
      prev.parentNode.hidden = prev.disabled && next.disabled;
    };
    const arrows = h('div', { class: 'ym-arrows' }, prev, next);
    track.addEventListener('scroll', update, { passive: true });
    requestAnimationFrame(update);
    setTimeout(update, 500);
    return h('section', { class: 'ym-section' },
      h('div', { class: 'ym-section-head' },
        h('h2', { class: 'ym-section-title' }, title),
        sub ? h('span', { class: 'ym-section-sub' }, sub) : null,
        h('span', { class: 'ym-flex' }),
        action || null,
        arrows),
      track);
  }

  function plainSection(title, child, { sub, action } = {}) {
    return h('section', { class: 'ym-section' },
      h('div', { class: 'ym-section-head' }, h('h2', { class: 'ym-section-title' }, title), sub ? h('span', { class: 'ym-section-sub' }, sub) : null, h('span', { class: 'ym-flex' }), action || null),
      child);
  }

  function art(src, px, cls = 'ym-art') {
    const img = h('img', { src: sized(src, px), alt: '', loading: 'lazy', decoding: 'async' });
    img.addEventListener('error', () => { img.style.visibility = 'hidden'; }, { once: true });
    return h('div', { class: cls }, img);
  }

  // Album / playlist / chart cover.
  function card(item, onOpen) {
    const open = onOpen || (() => openItem(item));
    const a = art(item.thumb, 400);
    a.append(h('button', { class: 'ym-hover-play', title: 'Play', 'aria-label': `Play ${item.title}`, onclick: (e) => { e.stopPropagation(); if (onOpen) onOpen(); else playItem(item); } }, icon('play')));
    return h('div', { class: 'ym-card', role: 'button', tabindex: '0', title: item.title, onclick: open, onkeydown: (e) => { if (e.key === 'Enter') open(); } },
      a,
      h('div', { class: 'ym-card-title' }, item.title),
      h('div', { class: 'ym-card-sub' }, item.subtitle || ''));
  }

  function artistCard(a) {
    return h('div', { class: 'ym-artist', role: 'button', tabindex: '0', title: a.title, onclick: () => openItem(a), onkeydown: (e) => { if (e.key === 'Enter') openItem(a); } },
      art(a.thumb, 320, 'ym-art round'),
      h('div', { class: 'ym-card-title' }, a.title),
      a.rank ? h('div', { class: 'ym-card-sub' }, `#${a.rank} `, trendMark(a.trend)) : null);
  }

  // One song: number (or art), title, artist, length. Hover shows play.
  function songRow(t, i, onPlay, { numbered, art: withArt = true, sub } = {}) {
    return h('div', { class: `ym-song${t.unavailable ? ' off' : ''}`, role: 'button', tabindex: '0', onclick: () => onPlay(i), onkeydown: (e) => { if (e.key === 'Enter') onPlay(i); } },
      numbered ? h('span', { class: 'ym-song-num' }, h('span', { class: 'n' }, String(t.rank || i + 1)), h('span', { class: 'p' }, icon('play'))) : null,
      withArt ? h('div', { class: 'ym-song-art' }, h('img', { src: t.thumb || U.thumbFor(t.id, 'mqdefault'), alt: '', loading: 'lazy' }), numbered ? null : h('span', { class: 'p' }, icon('play'))) : null,
      h('div', { class: 'ym-song-text' },
        h('div', { class: 'ym-song-title' }, t.title, numbered && t.trend ? trendMark(t.trend) : null),
        h('div', { class: 'ym-song-sub' }, sub != null ? sub : [t.artist, t.album].filter(Boolean).join(' · '))),
      h('span', { class: 'ym-song-dur' }, t.duration ? U.fmtClock(t.duration) : ''));
  }

  // Songs in columns of four that scroll sideways (Quick Picks, Top Songs).
  function songColumns(title, tracks, { sub, numbered, listId, playTitle } = {}) {
    const play = (i) => playQueue(tracks, i, { title: playTitle || title, listId });
    const all = h('button', { class: 'ym-pill', onclick: () => play(0) }, icon('play'), 'Play');
    return shelf(title, tracks.map((t, i) => songRow(t, i, play, { numbered })), { sub, cls: 'cols', action: all });
  }

  function playButtons(tracks, opts) {
    return h('div', { class: 'ym-buttons' },
      h('button', { class: 'ym-pill solid', onclick: () => playQueue(tracks, 0, opts) }, icon('play'), 'Play'),
      h('button', { class: 'ym-pill', onclick: () => playQueue(tracks, 0, { ...opts, shuffle: true }) }, icon('shuffle'), 'Shuffle'));
  }

  function moodTile(m) {
    return h('button', { class: 'ym-genre', style: { '--mood': m.color }, onclick: () => openItem(m) }, h('i'), h('span', null, m.title));
  }

  function skeleton() {
    return pane('ym-skel',
      [0, 1, 2].map(() => pane('ym-skel-row', h('div', { class: 'yf-skel ym-skel-title' }),
        pane('ym-skel-cards', Array.from({ length: 6 }, () => h('div', { class: 'yf-skel ym-skel-card' }))))));
  }

  // ---------------- the Music tab ----------------
  const VIEWS = [['listen', 'Listen Now'], ['charts', 'Charts'], ['browse', 'Browse']];

  function header(current) {
    return h('header', { class: 'ym-head' },
      h('div', { class: 'ym-head-row' },
        h('h1', { class: 'ym-title' }, 'Music'),
        h('span', { class: 'ym-flex' }),
        h('button', { class: 'ym-search-btn', onclick: () => YF.app.focusSearch && YF.app.focusSearch() }, icon('search'), 'Search songs')),
      h('nav', { class: 'ym-tabs', role: 'tablist' }, VIEWS.map(([id, label]) => h('button', {
        class: `ym-tab${id === current ? ' on' : ''}`, role: 'tab', 'aria-selected': String(id === current),
        onclick: () => { YF.store.setSetting('musicView', id); YF.app.show('music'); },
      }, label))));
  }

  function page() {
    const view = VIEWS.some(([id]) => id === YF.store.settings().musicView) ? YF.store.settings().musicView : 'listen';
    const body = pane('ym-body', skeleton());
    const el = h('div', { class: 'ym-page' }, header(view), body);
    const fill = view === 'charts' ? chartsView : view === 'browse' ? browseView : listenView;
    fill(body).catch((err) => {
      console.error('[youflix] music', err);
      body.replaceChildren(YF.ui.errorBox(err, () => YF.app.show('music')));
    });
    return el;
  }

  async function listenView(body) {
    const [home, rel] = await U.pool([() => api.home(), () => api.newReleases()], 2, null);
    if (!home && !rel) throw new Error('YouTube Music didn\'t answer');
    const parts = [];
    const recent = Object.values(YF.store.state.mrecent || {}).sort((a, b) => b.at - a.at).map((e) => e.meta).filter((t) => t && t.id);
    if (recent.length) {
      parts.push(shelf('Recently Played', recent.slice(0, 20).map((t, i) => card(
        { kind: 'track', ...t, thumb: t.thumb || U.thumbFor(t.id, 'hqdefault'), subtitle: t.artist },
        () => playQueue(recent, i, { title: 'Recently Played' }),
      ))));
    }
    const homeShelves = home || [];
    const picks = homeShelves.find((sh) => sh.items.filter((i) => i.kind === 'track').length >= 4);
    if (picks) parts.push(songColumns(picks.title || 'Quick Picks', picks.items.filter((i) => i.kind === 'track')));
    const albums = (rel || []).flatMap((sh) => sh.items.filter((i) => i.kind === 'album' || i.kind === 'playlist'));
    if (albums.length) parts.push(shelf('New Releases', albums.slice(0, 24).map(card)));
    // At most two more of YouTube Music's own shelves: enough to explore, not a wall.
    homeShelves.filter((sh) => sh !== picks)
      .map((sh) => ({ title: sh.title, cards: sh.items.filter((i) => i.kind === 'playlist' || i.kind === 'album') }))
      .filter((sh) => sh.title && sh.cards.length >= 4)
      .slice(0, 2)
      .forEach((sh) => parts.push(shelf(sh.title, sh.cards.map(card))));
    body.replaceChildren(...(parts.length ? parts : [h('div', { class: 'yf-empty' }, 'Nothing to play yet. Try Charts.')]));
  }

  async function chartsView(body) {
    const cfg = await config();
    const country = YF.store.settings().musicCountry || (cfg.gl ? cfg.gl : GLOBAL);
    const charts = await api.charts(country);
    const chartShelves = charts.shelves || [];
    const cards = chartShelves.flatMap((sh) => sh.items.filter((i) => i.kind === 'playlist'));
    const artists = chartShelves.flatMap((sh) => sh.items.filter((i) => i.kind === 'artist'));
    const countries = charts.countries || [];
    const nameOf = (code) => (code === GLOBAL ? 'Global' : (countries.find((c) => c.code === code) || {}).name || code);

    const select = h('select', { class: 'ym-select', 'aria-label': 'Chart country', onchange: (e) => { YF.store.setSetting('musicCountry', e.target.value); YF.app.show('music'); } },
      [{ code: GLOBAL, name: 'Global' }, ...countries.filter((c) => c.code !== GLOBAL).sort((a, b) => a.name.localeCompare(b.name))]
        .map((c) => h('option', { value: c.code, selected: c.code === country || null }, c.name)));
    const parts = [h('div', { class: 'ym-chart-bar' }, h('span', null, 'Charts for'), countries.length ? select : h('b', null, nameOf(country)))];

    const feat = cards.find((c) => /top 100/i.test(c.title)) || cards.find((c) => /daily top/i.test(c.title)) || cards[0];
    if (feat) {
      try {
        const d = await api.detail(feat.browseId);
        if (d.tracks.length) parts.push(songColumns('Top Songs', d.tracks.slice(0, 40), { sub: nameOf(country), numbered: true, listId: d.playlistId, playTitle: d.title }));
      } catch { /* no top songs */ }
    }
    if (cards.length) parts.push(shelf('Charts', cards.map(card), { sub: nameOf(country) }));
    if (artists.length) parts.push(shelf('Top Artists', artists.slice(0, 30).map(artistCard), { sub: 'This week', cls: 'artists' }));
    body.replaceChildren(...parts);
  }

  async function browseView(body) {
    const moods = await api.moods();
    const parts = (moods || []).map((sh) => {
      const tiles = sh.items.filter((i) => i.kind === 'mood');
      return tiles.length ? plainSection(sh.title || 'Browse', pane('ym-genres', tiles.map(moodTile))) : null;
    }).filter(Boolean);
    body.replaceChildren(...(parts.length ? parts : [h('div', { class: 'yf-empty' }, 'Nothing to browse right now.')]));
  }

  function backLink(label = 'Music') {
    return h('button', { class: 'ym-back', onclick: () => YF.app.show('music') }, icon('left'), label);
  }

  // ---------------- album / playlist / chart ----------------
  function detailPage({ browseId, title, thumb }) {
    const cover = art(thumb, 600, 'ym-art ym-cover');
    const type = h('div', { class: 'ym-kind' }, '');
    const titleEl = h('h1', { class: 'ym-album-title' }, title || '');
    const artistEl = h('div', { class: 'ym-album-artist' });
    const meta = h('div', { class: 'ym-album-meta' });
    const desc = h('p', { class: 'ym-album-desc' });
    const actions = h('div', { class: 'ym-buttons' });
    const list = h('div', { class: 'ym-list' }, Array.from({ length: 8 }, () => h('div', { class: 'yf-skel ym-skel-song' })));
    const el = h('div', { class: 'ym-page ym-detail' },
      h('div', { class: 'ym-detail-top' }, backLink()),
      h('header', { class: 'ym-album' }, cover, h('div', { class: 'ym-album-text' }, type, titleEl, artistEl, meta, desc, actions)),
      list);
    api.detail(browseId).then((d) => {
      cover.replaceWith(art(d.cover || thumb, 600, 'ym-art ym-cover'));
      type.textContent = d.isChart ? 'Chart' : d.type || 'Playlist';
      titleEl.textContent = d.title || title || '';
      artistEl.replaceChildren(...(d.artist ? [h('a', { onclick: () => d.artistId && YF.actions.openChannel(d.artistId, d.artist) }, d.artist)] : []));
      const total = d.tracks.reduce((a, t) => a + (t.duration || 0), 0);
      meta.textContent = [d.subtitle.split(' • ').slice(1).join(' · '), `${d.tracks.length} songs`, total ? U.fmtLength(total) : null].filter(Boolean).join(' · ');
      desc.textContent = d.desc || '';
      const opts = { title: d.title, listId: d.playlistId };
      actions.replaceChildren(...playButtons(d.tracks, opts).children);
      const play = (i) => playQueue(d.tracks, i, opts);
      // Album tracks share one artist: say it once, up top, not on every row.
      const sameArtist = d.tracks.length > 1 && d.tracks.every((t) => t.artist === d.tracks[0].artist);
      list.replaceChildren(...(d.tracks.length
        ? d.tracks.map((t, i) => songRow(t, i, play, { numbered: true, art: !sameArtist || d.isChart, sub: sameArtist && !d.isChart ? '' : t.artist }))
        : [h('div', { class: 'yf-empty' }, 'No playable songs here.')]));
    }).catch((err) => list.replaceChildren(YF.ui.errorBox(err, () => YF.app.show('mdetail', { browseId, title, thumb }))));
    return el;
  }

  function moodPage({ params, title }) {
    const body = pane('ym-body', skeleton());
    const el = h('div', { class: 'ym-page ym-detail' },
      h('div', { class: 'ym-detail-top' }, h('button', { class: 'ym-back', onclick: () => { YF.store.setSetting('musicView', 'browse'); YF.app.show('music'); } }, icon('left'), 'Browse')),
      h('h1', { class: 'ym-title ym-mood-title' }, title || ''),
      body);
    api.mood(params).then((m) => {
      const parts = m.shelves.map((sh) => {
        const cards = sh.items.filter((i) => i.kind === 'playlist' || i.kind === 'album');
        return cards.length ? shelf(sh.title, cards.map(card)) : null;
      }).filter(Boolean);
      body.replaceChildren(...(parts.length ? parts : [h('div', { class: 'yf-empty' }, 'Nothing here yet.')]));
    }).catch((err) => body.replaceChildren(YF.ui.errorBox(err)));
    return el;
  }

  // ---------------- search ----------------
  // Songs play as a queue in listening mode (audio only), like any music here.
  function searchPage(q) {
    const body = pane('ym-body', pane('ym-list', Array.from({ length: 8 }, () => h('div', { class: 'yf-skel ym-skel-song' }))));
    const el = h('div', { class: 'ym-page ym-search' },
      h('header', { class: 'ym-head' },
        h('div', { class: 'ym-head-row' }, h('h1', { class: 'ym-title' }, 'Search')),
        h('div', { class: 'ym-search-q' }, 'Results for ', h('b', null, `“${q}”`))),
      body);
    api.search(q).then((r) => {
      const parts = [];
      if (r.songs.length) {
        const songs = r.songs.slice(0, 20);
        const opts = { title: `“${q}”` };
        const play = (i) => playQueue(songs, i, opts);
        parts.push(plainSection('Songs', pane('ym-list', songs.map((t, i) => songRow(t, i, play))), { action: playButtons(songs, opts) }));
      }
      if (r.albums.length) parts.push(shelf('Albums', r.albums.slice(0, 20).map(card)));
      if (r.artists.length) parts.push(shelf('Artists', r.artists.slice(0, 20).map(artistCard), { cls: 'artists' }));
      body.replaceChildren(...(parts.length ? parts : [h('div', { class: 'yf-empty' }, h('h3', null, 'No matches'), `Nothing on YouTube Music for “${q}”. Try another song or artist.`)]));
    }).catch((err) => body.replaceChildren(YF.ui.errorBox(err, () => YF.app.show('msearch', q))));
    return el;
  }

  YF.music = { api, page, detailPage, moodPage, searchPage, playQueue, readQueue, asVideo, shelves, parseListItem, parseTwoRow };
})();

// Music: Spotify-style browsing of YouTube Music in the Youflix UI.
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
  async function call(body, anon = false) {
    try {
      const text = await YF.api.bridge('innertube', { endpoint: 'browse', body, client: 'WEB_REMIX', anon });
      return JSON.parse(text);
    } catch (e) {
      if (!anon) return call(body, true); // a signed-in request was refused: use public data
      throw e;
    }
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
    const watch = deep(r.overlay, 'watchEndpoint') || deep(cols[0], 'watchEndpoint');
    const id = (r.playlistItemData && r.playlistItemData.videoId) || (watch && watch.videoId);
    if (!id) return null;
    const runs = (cols[1] && cols[1].runs) || [];
    const artistRun = runs.find((x) => x.navigationEndpoint && x.navigationEndpoint.browseEndpoint && /ARTIST|CHANNEL/.test(pageType(x.navigationEndpoint) || 'CHANNEL'));
    return {
      kind: 'track', id,
      title: U.txt(cols[0]),
      artist: U.txt(cols[1]).split(' • ')[0],
      artistId: artistRun ? artistRun.navigationEndpoint.browseEndpoint.browseId : null,
      extra: U.txt(cols[2]),
      duration: U.parseDuration(fixed[0]),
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

  // ---------------- colour ----------------
  // Average the cover art (weighted toward saturated pixels) for a header tint.
  function tintFrom(url, apply) {
    if (!url) return;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const c = document.createElement('canvas');
        c.width = c.height = 24;
        const x = c.getContext('2d', { willReadFrequently: true });
        x.drawImage(img, 0, 0, 24, 24);
        const d = x.getImageData(0, 0, 24, 24).data;
        let r = 0, g = 0, b = 0, wsum = 0;
        for (let i = 0; i < d.length; i += 4) {
          const mx = Math.max(d[i], d[i + 1], d[i + 2]), mn = Math.min(d[i], d[i + 1], d[i + 2]);
          const w = 0.15 + ((mx - mn) / 255) * (mx / 255);
          r += d[i] * w; g += d[i + 1] * w; b += d[i + 2] * w; wsum += w;
        }
        r /= wsum; g /= wsum; b /= wsum;
        const k = 150 / Math.max(1, Math.max(r, g, b)); // normalise brightness so text stays readable
        apply(`rgb(${Math.round(Math.min(255, r * k))}, ${Math.round(Math.min(255, g * k))}, ${Math.round(Math.min(255, b * k))})`);
      } catch { /* cross-origin image without CORS: keep the default tint */ }
    };
    img.src = url;
  }

  // ---------------- components ----------------
  function trendMark(trend) {
    if (!trend) return null;
    if (trend === 'up') return h('span', { class: 'ym-trend up', title: 'Moved up' }, '▲');
    if (trend === 'down') return h('span', { class: 'ym-trend down', title: 'Moved down' }, '▼');
    if (trend === 'same') return h('span', { class: 'ym-trend same', title: 'No change' }, '–');
    return h('span', { class: 'ym-trend new', title: 'New entry' }, 'NEW');
  }

  function shelf(title, children, { sub, cls } = {}) {
    const track = h('div', { class: `ym-track${cls ? ` ${cls}` : ''}` }, children);
    const prev = h('button', { class: 'ym-arrow prev', 'aria-label': 'Scroll left', onclick: () => track.scrollBy({ left: -track.clientWidth * 0.85, behavior: 'smooth' }) }, icon('left'));
    const next = h('button', { class: 'ym-arrow next', 'aria-label': 'Scroll right', onclick: () => track.scrollBy({ left: track.clientWidth * 0.85, behavior: 'smooth' }) }, icon('right'));
    const update = () => {
      prev.hidden = track.scrollLeft < 8;
      next.hidden = track.scrollLeft + track.clientWidth >= track.scrollWidth - 8;
    };
    track.addEventListener('scroll', update, { passive: true });
    requestAnimationFrame(update);
    setTimeout(update, 400);
    return h('section', { class: 'ym-shelf' },
      h('div', { class: 'ym-shelf-head' }, h('h2', { class: 'ym-shelf-title' }, title), sub ? h('span', { class: 'ym-shelf-sub' }, sub) : null),
      h('div', { class: 'ym-scroller' }, prev, track, next));
  }

  function card(item) {
    const play = h('button', { class: 'ym-card-play', title: 'Play', 'aria-label': `Play ${item.title}`, onclick: (e) => { e.stopPropagation(); playItem(item); } }, icon('play'));
    return h('div', { class: `ym-card ${item.kind}`, role: 'button', tabindex: '0', title: item.title, onclick: () => openItem(item), onkeydown: (e) => { if (e.key === 'Enter') openItem(item); } },
      h('div', { class: 'ym-card-art' }, h('img', { src: sized(item.thumb, 400), alt: '', loading: 'lazy', decoding: 'async' }), play),
      h('div', { class: 'ym-card-title' }, item.title),
      h('div', { class: 'ym-card-sub' }, item.subtitle || ''));
  }

  function artistCard(a) {
    return h('div', { class: 'ym-artist', role: 'button', tabindex: '0', title: a.title, onclick: () => openItem(a), onkeydown: (e) => { if (e.key === 'Enter') openItem(a); } },
      h('div', { class: 'ym-artist-art' }, h('img', { src: sized(a.thumb, 320), alt: '', loading: 'lazy' }),
        a.rank ? h('span', { class: 'ym-artist-rank' }, `#${a.rank}`) : null),
      h('div', { class: 'ym-artist-name' }, a.title),
      h('div', { class: 'ym-artist-sub' }, trendMark(a.trend), h('span', null, a.subtitle || 'Artist')));
  }

  function moodTile(m) {
    return h('button', { class: 'ym-mood', style: { '--mood': m.color }, onclick: () => openItem(m) },
      h('span', { class: 'ym-mood-title' }, m.title),
      h('i', { class: 'ym-mood-shape', 'aria-hidden': 'true' }));
  }

  // Compact song tiles (YouTube Music "Quick picks" style), four rows deep.
  function songGrid(tracks, title) {
    const cells = tracks.map((t, i) => h('button', { class: 'ym-song', onclick: () => playQueue(tracks, i, { title }) },
      h('div', { class: 'ym-song-art' }, h('img', { src: t.thumb, alt: '', loading: 'lazy' }), h('i', null, icon('play'))),
      h('div', { class: 'ym-song-text' }, h('div', { class: 'ym-song-title' }, t.title), h('div', { class: 'ym-song-sub' }, t.artist || ''))));
    return cells;
  }

  function trackTable(tracks, { onPlay, ranks, coverFallback } = {}) {
    const extraLabel = ranks ? '' : tracks.some((t) => /plays|views/i.test(t.extra || '')) ? 'Plays' : tracks.some((t) => t.extra) ? 'Album' : '';
    const rows = tracks.map((t, i) => {
      const num = h('div', { class: 'ym-col-num' },
        h('span', { class: 'ym-num' }, String(t.rank || i + 1)),
        h('span', { class: 'ym-num-play' }, icon('play')),
        ranks ? trendMark(t.trend) : null);
      const artistEl = t.artistId
        ? h('a', { class: 'ym-artist-link', onclick: (e) => { e.stopPropagation(); YF.actions.openChannel(t.artistId, t.artist); } }, t.artist)
        : h('span', null, t.artist || '');
      return h('div', { class: `ym-row${t.unavailable ? ' off' : ''}`, role: 'button', tabindex: '0', onclick: () => onPlay(i), onkeydown: (e) => { if (e.key === 'Enter') onPlay(i); } },
        num,
        h('div', { class: 'ym-col-title' },
          h('img', { src: t.thumb || coverFallback || U.thumbFor(t.id, 'mqdefault'), alt: '', loading: 'lazy' }),
          h('div', { class: 'ym-col-text' }, h('div', { class: 'ym-row-title' }, t.title), h('div', { class: 'ym-row-artist' }, artistEl))),
        h('div', { class: 'ym-col-extra' }, t.extra || ''),
        h('div', { class: 'ym-col-dur' }, t.duration ? U.fmtClock(t.duration) : ''));
    });
    return h('div', { class: 'ym-table' },
      h('div', { class: 'ym-thead' }, h('div', { class: 'ym-col-num' }, '#'), h('div', null, 'Title'), h('div', { class: 'ym-col-extra' }, extraLabel), h('div', { class: 'ym-col-dur' }, h('span', { class: 'ym-clock', 'aria-label': 'Duration' }, '◷'))),
      rows);
  }

  function skeleton() {
    return h('div', { class: 'ym-skel' },
      h('div', { class: 'ym-skel-hero yf-skel' }),
      [0, 1].map(() => h('div', { class: 'ym-skel-row' }, h('div', { class: 'yf-skel ym-skel-title' }),
        h('div', { class: 'ym-skel-cards' }, Array.from({ length: 7 }, () => h('div', { class: 'yf-skel ym-skel-card' }))))));
  }

  // ---------------- pages ----------------
  function countryBar(current, countries, userGl) {
    const name = (code) => (countries.find((c) => c.code === code) || {}).name || code;
    const pick = (code) => { YF.store.setSetting('musicCountry', code); YF.app.show('music'); };
    const chips = [GLOBAL];
    if (userGl && userGl !== GLOBAL && countries.some((c) => c.code === userGl)) chips.push(userGl);
    if (!chips.includes(current)) chips.push(current);
    const select = h('select', { class: 'ym-country-select', 'aria-label': 'Chart country', onchange: (e) => pick(e.target.value) },
      h('option', { value: '', disabled: true, selected: true }, 'More countries'),
      countries.filter((c) => !chips.includes(c.code)).sort((a, b) => a.name.localeCompare(b.name)).map((c) => h('option', { value: c.code }, c.name)));
    return h('div', { class: 'ym-countries' },
      h('span', { class: 'ym-countries-label' }, 'Charts for'),
      chips.map((code) => h('button', { class: `ym-chip${code === current ? ' on' : ''}`, onclick: () => pick(code) }, code === GLOBAL ? 'Global' : name(code))),
      countries.length ? select : null);
  }

  function heroBlock(feat, d, countryName) {
    const top = d.tracks.slice(0, 5);
    const el = h('section', { class: 'ym-hero' },
      h('div', { class: 'ym-hero-bg' }),
      h('div', { class: 'ym-hero-inner' },
        h('div', { class: 'ym-hero-cover', onclick: () => openItem(feat) }, h('img', { src: sized(d.cover || feat.thumb, 600), alt: '' })),
        h('div', { class: 'ym-hero-text' },
          h('div', { class: 'ym-kicker' }, U.brandY(), `Featured chart · ${countryName}`),
          h('h1', { class: 'ym-hero-title' }, d.title || feat.title),
          h('p', { class: 'ym-hero-desc' }, d.desc || `${d.stats}`),
          h('div', { class: 'ym-hero-meta' }, [d.subtitle, d.stats].filter(Boolean).join('  ·  ')),
          h('div', { class: 'ym-actions' },
            h('button', { class: 'ym-play-big', title: 'Play', 'aria-label': 'Play chart', onclick: () => playQueue(d.tracks, 0, { title: d.title, listId: d.playlistId }) }, icon('play')),
            h('button', { class: 'ym-shuffle', title: 'Shuffle', onclick: () => playQueue(d.tracks, 0, { title: d.title, shuffle: true }) }, icon('shuffle'), 'Shuffle'),
            h('button', { class: 'ym-ghost', onclick: () => openItem(feat) }, 'See all ', String(d.tracks.length)))),
        h('ol', { class: 'ym-hero-top' }, top.map((t, i) => h('li', { onclick: () => playQueue(d.tracks, i, { title: d.title, listId: d.playlistId }) },
          h('span', { class: 'ym-hero-rank' }, String(t.rank || i + 1)),
          h('img', { src: t.thumb || U.thumbFor(t.id, 'mqdefault'), alt: '' }),
          h('div', { class: 'ym-hero-song' }, h('b', null, t.title), h('span', null, t.artist)),
          trendMark(t.trend))))));
    tintFrom(d.cover || feat.thumb, (c) => el.style.setProperty('--ym-tint', c));
    return el;
  }

  function page() {
    const el = h('div', { class: 'ym-page' }, skeleton());
    (async () => {
      const cfg = await config();
      const country = YF.store.settings().musicCountry || (cfg.gl ? cfg.gl : GLOBAL);
      const [charts, home, rel, moods] = await U.pool([
        () => api.charts(country), () => api.home(), () => api.newReleases(), () => api.moods(),
      ], 4, null);
      if (!charts && !home && !rel) throw new Error('YouTube Music didn\'t answer');

      const chartShelves = (charts && charts.shelves) || [];
      const chartCards = chartShelves.flatMap((s) => s.items.filter((i) => i.kind === 'playlist'));
      const artists = chartShelves.flatMap((s) => s.items.filter((i) => i.kind === 'artist'));
      const countries = (charts && charts.countries) || [];
      const countryName = country === GLOBAL ? 'Global' : (countries.find((c) => c.code === country) || {}).name || country;

      const parts = [];
      const feat = chartCards.find((c) => /top 100/i.test(c.title)) || chartCards.find((c) => /daily top/i.test(c.title)) || chartCards[0];
      if (feat) {
        try { parts.push(heroBlock(feat, await api.detail(feat.browseId), countryName)); } catch { /* no hero */ }
      }
      if (!parts.length) parts.push(h('div', { class: 'ym-page-head' }, h('h1', { class: 'yf-page-title' }, 'Music')));
      parts.push(countryBar(country, countries, cfg.gl));

      if (chartCards.length) parts.push(shelf('Charts', chartCards.map(card), { sub: countryName }));
      if (artists.length) parts.push(shelf('Top Artists', artists.slice(0, 30).map(artistCard), { sub: `${countryName} · this week`, cls: 'artists' }));

      const relShelves = rel || [];
      const albums = relShelves.flatMap((s) => s.items.filter((i) => i.kind === 'album' || i.kind === 'playlist'));
      const videos = relShelves.flatMap((s) => s.items.filter((i) => i.kind === 'video'));
      if (albums.length) parts.push(shelf('New Releases', albums.map(card), { sub: 'Albums & singles out this week' }));
      if (videos.length) parts.push(h('div', { class: 'ym-rows' }, YF.ui.row({ id: 'm-videos', title: 'New Music Videos', items: YF.app.score(videos) })));

      for (const s of home || []) {
        const tracks = s.items.filter((i) => i.kind === 'track');
        const cards = s.items.filter((i) => i.kind === 'playlist' || i.kind === 'album');
        const vids = s.items.filter((i) => i.kind === 'video');
        const arts = s.items.filter((i) => i.kind === 'artist');
        if (tracks.length >= 4) parts.push(shelf(s.title || 'Quick picks', songGrid(tracks, s.title || 'Quick picks'), { cls: 'songs' }));
        else if (cards.length) parts.push(shelf(s.title, cards.map(card)));
        else if (vids.length >= 4) parts.push(h('div', { class: 'ym-rows' }, YF.ui.row({ id: `m-${s.title}`, title: s.title, items: YF.app.score(vids) })));
        else if (arts.length) parts.push(shelf(s.title, arts.map(artistCard), { cls: 'artists' }));
      }

      for (const s of moods || []) {
        const tiles = s.items.filter((i) => i.kind === 'mood');
        if (tiles.length) parts.push(h('section', { class: 'ym-shelf' }, h('div', { class: 'ym-shelf-head' }, h('h2', { class: 'ym-shelf-title' }, s.title || 'Browse')), h('div', { class: 'ym-moods' }, tiles.map(moodTile))));
      }
      el.replaceChildren(...parts);
    })().catch((err) => {
      console.error('[youflix] music', err);
      el.replaceChildren(YF.ui.errorBox(err, () => YF.app.show('music')));
    });
    return el;
  }

  function backChip() {
    return h('button', { class: 'ym-back', onclick: () => YF.app.show('music') }, icon('back'), 'Music');
  }

  function detailPage({ browseId, title, thumb }) {
    const head = h('header', { class: 'ym-dhead' },
      h('div', { class: 'ym-dhead-bg' }),
      h('div', { class: 'ym-dhead-inner' },
        backChip(),
        h('div', { class: 'ym-dhead-main' },
          h('div', { class: 'ym-dcover' }, thumb ? h('img', { src: sized(thumb, 600), alt: '' }) : null),
          h('div', { class: 'ym-dtext' }, h('div', { class: 'ym-dtype' }, ''), h('h1', { class: 'ym-dtitle' }, title || ''), h('div', { class: 'ym-dmeta' }, ''), h('p', { class: 'ym-ddesc' }, '')))));
    const body = h('div', { class: 'ym-dbody' }, h('div', { class: 'ym-skel-list' }, Array.from({ length: 8 }, () => h('div', { class: 'yf-skel' }))));
    const el = h('div', { class: 'ym-page ym-detail' }, head, body);
    if (thumb) tintFrom(thumb, (c) => el.style.setProperty('--ym-tint', c));
    api.detail(browseId).then((d) => {
      el.querySelector('.ym-dcover').replaceChildren(h('img', { src: sized(d.cover || thumb, 600), alt: '' }));
      el.querySelector('.ym-dtype').textContent = d.isChart ? 'Chart' : d.type || 'Playlist';
      el.querySelector('.ym-dtitle').textContent = d.title || title || '';
      const meta = el.querySelector('.ym-dmeta');
      meta.replaceChildren(...[ // replaceChildren would print null as text
        d.artist ? h('a', { class: 'ym-artist-link strong', onclick: () => d.artistId && YF.actions.openChannel(d.artistId, d.artist) }, d.artist) : null,
        d.artist ? h('span', { class: 'ym-dot' }, '•') : null,
        h('span', null, [d.subtitle.split(' • ').slice(1).join(' • '), d.stats].filter(Boolean).join('  •  ')),
      ].filter(Boolean));
      el.querySelector('.ym-ddesc').textContent = d.desc || '';
      if (d.cover) tintFrom(d.cover, (c) => el.style.setProperty('--ym-tint', c));
      const play = (i, shuffle) => playQueue(d.tracks, i, { title: d.title, listId: d.playlistId, shuffle });
      body.replaceChildren(
        h('div', { class: 'ym-actions' },
          h('button', { class: 'ym-play-big', title: 'Play', 'aria-label': 'Play', onclick: () => play(0) }, icon('play')),
          h('button', { class: 'ym-shuffle', title: 'Shuffle', onclick: () => play(0, true) }, icon('shuffle'), 'Shuffle'),
          h('span', { class: 'ym-dcount' }, `${d.tracks.length} songs`)),
        d.tracks.length ? trackTable(d.tracks, { onPlay: (i) => play(i), ranks: d.isChart, coverFallback: d.cover }) : h('div', { class: 'yf-empty' }, 'No playable songs here.'));
    }).catch((err) => body.replaceChildren(YF.ui.errorBox(err, () => YF.app.show('mdetail', { browseId, title, thumb }))));
    return el;
  }

  function moodPage({ params, title, color }) {
    const body = h('div', null, skeleton());
    const el = h('div', { class: 'ym-page ym-mood-page', style: { '--ym-tint': color || '#e50914' } },
      h('header', { class: 'ym-dhead short' }, h('div', { class: 'ym-dhead-bg' }),
        h('div', { class: 'ym-dhead-inner' }, backChip(), h('h1', { class: 'ym-dtitle' }, title || ''))),
      body);
    api.mood(params).then((m) => {
      const parts = m.shelves.map((s) => {
        const cards = s.items.filter((i) => i.kind === 'playlist' || i.kind === 'album');
        return cards.length ? shelf(s.title, cards.map(card)) : null;
      }).filter(Boolean);
      body.replaceChildren(...(parts.length ? parts : [h('div', { class: 'yf-empty' }, 'Nothing here yet.')]));
    }).catch((err) => body.replaceChildren(YF.ui.errorBox(err)));
    return el;
  }

  YF.music = { api, page, detailPage, moodPage, playQueue, readQueue, asVideo, shelves, parseListItem, parseTwoRow };
})();

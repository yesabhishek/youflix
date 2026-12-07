// The three tabs (Home, Subscriptions, Continue Watching) plus Search and
// Channel views. Each returns a DOM node and fills it asynchronously.
(() => {
  const YF = window.YF;
  const U = YF.util;
  const { h, icon } = U;
  const S = () => YF.store.state;
  const E = () => YF.engine;

  const MIN = 60e3;
  // Drop engine scratch fields (Sets, scores) before caching.
  const clean = (x) => JSON.parse(JSON.stringify(x, (k, v) => (k.startsWith('_') ? undefined : v)));
  const items = (p) => p.then((r) => (r && r.items) || []);

  async function cached(key, ttl, fetcher) {
    const hit = await YF.store.cacheGet(key, ttl);
    if (hit) return hit;
    const fresh = await fetcher();
    YF.store.cacheSet(key, clean(fresh));
    return fresh;
  }

  // Shared "core" data used by Home and the engine profile.
  function coreData() {
    return cached('core', 15 * MIN, async () => {
      const [home, subsFeed, history, liked, subs] = await U.pool([
        () => items(YF.api.home(3)),
        () => items(YF.api.subsFeed(1)),
        () => items(YF.api.history(1)),
        () => items(YF.api.liked()),
        () => YF.api.subscriptions(),
      ], 5, null);
      return { home: home || [], subsFeed: subsFeed || [], history: history || [], liked: liked || [], subs: subs || [] };
    });
  }

  function chooseHubs(P, n = 3) {
    const scored = YF.api.HUBS.map((hub) => ({ hub, s: hub.words.reduce((a, w) => a + Math.max(0, P.tok.get(w) || 0), 0) }));
    scored.sort((a, b) => b.s - a.s);
    const picked = scored.filter((x) => x.s > 0.5).slice(0, 2).map((x) => x.hub);
    // Always mix in one rotating hub so Home keeps an "explore" element.
    const others = scored.map((x) => x.hub).filter((hb) => !picked.includes(hb));
    const day = Math.floor(Date.now() / 864e5);
    while (picked.length < n && others.length) picked.push(others.splice(day % others.length, 1)[0]);
    return picked;
  }

  // ---------------- Home ----------------
  function home() {
    const el = h('div', { class: 'yf-home-page' }, YF.ui.skeletonRows(3, true));
    (async () => {
      const core = await coreData();
      if (!el.isConnected && !el.parentNode) return;
      const P = YF.app.setProfile(core);
      const A = E().homeA(core, P, S());

      const rowsEl = h('div', { class: 'yf-rows' });
      const loggedOut = !core.home.length && !core.subsFeed.length && !core.history.length;
      const parts = [];
      if (A.hero) {
        const kicker = A.hero.ageDays != null && A.hero.ageDays <= 3 ? `New from ${A.hero.channel}` : 'Top pick for you today';
        parts.push(YF.ui.hero(A.hero, { kicker }));
      } else {
        parts.push(h('div', { style: { height: '110px' } }));
      }
      if (loggedOut) {
        rowsEl.append(h('div', { class: 'yf-banner', style: A.hero ? null : { marginTop: '0' } }, icon('info'),
          'Sign in to YouTube (avatar in the top right of youtube.com) to get your own home feed, subscriptions and history. Until then, Youflix shows what\'s popular.'));
      }
      A.rows.forEach((r) => rowsEl.append(YF.ui.row(r)));
      const tail = h('div', null, YF.ui.skeletonRows(2, false));
      rowsEl.append(tail);
      parts.push(rowsEl);
      el.replaceChildren(...parts);

      // Phase B: fan out from what we learned.
      const seeds = E().seeds(S(), core.history, 2);
      const topics = E().topics(P, 2);
      const hubs = chooseHubs(P, 3);
      const key = `homeB:${seeds.map((s) => s.id).join(',')}|${topics.join(',')}|${hubs.map((x) => x.id).join(',')}`;
      const B = await cached(key, 20 * MIN, async () => {
        const res = await U.pool([
          ...seeds.map((s) => () => YF.api.related(s.id).then((r) => ({ seed: s, items: r.items }))),
          ...topics.map((t) => async () => {
            let r = await YF.api.search(t, YF.api.PARAMS.searchVideosThisMonth);
            if (r.items.length < 8) r = await YF.api.search(t);
            return { topic: t, items: r.items };
          }),
          ...hubs.map((hb) => () => YF.api.hub(hb).then((shelves) => ({ hub: { id: hb.id, name: hb.name }, shelves }))),
        ], 4, null);
        return {
          related: res.slice(0, seeds.length).filter(Boolean),
          searches: res.slice(seeds.length, seeds.length + topics.length).filter(Boolean),
          hubs: res.slice(seeds.length + topics.length).filter(Boolean),
        };
      });
      const rowsB = E().homeB({ ...core, ...B }, P, S(), A.used);
      tail.replaceChildren(...rowsB.map((r) => YF.ui.row(r)));
      if (!A.rows.length && !rowsB.length) tail.replaceChildren(h('div', { class: 'yf-empty' }, h('h3', null, 'Nothing to show yet'), 'YouTube returned an empty feed. Try Refresh in the profile menu.'));
    })().catch((err) => {
      console.error('[youflix]', err);
      el.replaceChildren(YF.ui.errorBox(err, () => YF.actions.refresh()));
    });
    return el;
  }

  // Re-render just the Continue Watching row (after coming back from a video).
  function refreshContinueRow(container) {
    const old = container.querySelector('[data-row="cw"]');
    const core = YF.app.core;
    const list = E().continueList(S(), (core && core.history) || []);
    if (!list.length) { if (old) old.remove(); return; }
    const fresh = YF.ui.row({ id: 'cw', title: 'Continue Watching', kind: 'continue', items: list.slice(0, 20) });
    if (old) old.replaceWith(fresh);
    else {
      const rows = container.querySelector('.yf-rows');
      if (rows) rows.prepend(fresh);
    }
  }

  // ---------------- date buckets ----------------
  const DAY = 864e5;
  const startOfDay = (t) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
  const startOfWeek = (t) => { const d = new Date(startOfDay(t)); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d.getTime(); }; // Monday
  const fmtDate = (t, opts) => new Date(t).toLocaleDateString(undefined, opts);

  function dayLabel(t, now = Date.now()) {
    const diff = Math.round((startOfDay(now) - startOfDay(t)) / DAY);
    if (diff <= 0) return 'Today';
    if (diff === 1) return 'Yesterday';
    if (diff < 7) return fmtDate(t, { weekday: 'long' });
    return fmtDate(t, { weekday: 'short', month: 'short', day: 'numeric', year: new Date(t).getFullYear() === new Date(now).getFullYear() ? undefined : 'numeric' });
  }

  // Which group a video falls in, from its (approximate) upload time.
  function bucketOf(v, mode, now) {
    if (v.ageDays == null) return { key: 'unknown', label: 'Earlier', order: -Infinity };
    const t = now - v.ageDays * DAY;
    if (mode === 'day') {
      const d = startOfDay(t);
      return { key: `d${d}`, label: dayLabel(t, now), order: d };
    }
    if (mode === 'week') {
      const w = startOfWeek(t);
      const n = Math.round((startOfWeek(now) - w) / (7 * DAY));
      const label = n <= 0 ? 'This week' : n === 1 ? 'Last week' : `Week of ${fmtDate(w, { month: 'short', day: 'numeric' })}`;
      return { key: `w${w}`, label, order: w };
    }
    const d = new Date(t);
    const m = d.getFullYear() * 12 + d.getMonth();
    const nd = new Date(now);
    const n = nd.getFullYear() * 12 + nd.getMonth() - m;
    const label = n <= 0 ? 'This month' : n === 1 ? 'Last month'
      : fmtDate(t, { month: 'long', year: d.getFullYear() === nd.getFullYear() ? undefined : 'numeric' });
    return { key: `m${m}`, label, order: m };
  }

  const isWatched = (v) => (v._watched || 0) > 0.9 || YF.store.isWatched(v.id);
  const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

  // ---------------- Subscriptions ----------------
  const SUBS_GROUPS = [['foryou', 'For you'], ['day', 'Day'], ['week', 'Week'], ['month', 'Month'], ['channel', 'Channel']];

  function subs() {
    const body = h('div', null, YF.ui.skeletonRows(3, false));
    const bar = h('div', { class: 'yf-filters yf-subs-bar' });
    const summary = h('div', { class: 'yf-page-sub', hidden: true });
    const el = h('div', { class: 'yf-page flush' },
      h('div', { class: 'yf-page-head' }, h('h1', { class: 'yf-page-title' }, 'Subscriptions'), summary),
      bar, body);
    const st = { core: null, items: [], continuation: null, loading: false };
    const setting = (k) => YF.store.settings()[k];

    function paintBar() {
      const mode = setting('subsGroup') || 'foryou';
      bar.replaceChildren(
        h('div', { class: 'yf-filter-group', role: 'group', 'aria-label': 'Group by' },
          h('span', { class: 'yf-filter-label' }, 'Group by'),
          SUBS_GROUPS.map(([id, label]) => h('button', {
            class: `ym-chip${mode === id ? ' on' : ''}`, 'aria-pressed': String(mode === id),
            onclick: () => { if (mode !== id) { YF.store.setSetting('subsGroup', id); render(); } },
          }, label))),
        mode === 'foryou' ? null : h('div', { class: 'yf-filter-group' },
          h('button', {
            class: `ym-chip${setting('subsUnwatched') ? ' on' : ''}`, 'aria-pressed': String(!!setting('subsUnwatched')),
            title: 'Only show videos you haven\'t watched yet',
            onclick: () => { YF.store.setSetting('subsUnwatched', !setting('subsUnwatched')); render(); },
          }, 'Unwatched only')));
    }

    function render() {
      paintBar();
      const mode = setting('subsGroup') || 'foryou';
      if (mode === 'foryou') renderForYou();
      else renderGrouped(mode);
    }

    function renderForYou() {
      summary.hidden = true;
      const { core } = st;
      const P = YF.app.getProfile();
      const channels = core.subs.slice().sort((a, b) => (b.hasNew ? 1 : 0) - (a.hasNew ? 1 : 0));
      const strip = h('div', { class: 'yf-chstrip' }, channels.map((c) => h('div', { class: 'yf-ch', title: c.name, onclick: () => YF.actions.openChannel(c.id, c.name) },
        c.avatar ? h('img', { src: c.avatar, alt: '', loading: 'lazy' }) : h('div', { class: 'yf-ch-ph' }),
        c.hasNew ? h('i', { class: 'yf-dot', title: 'New videos' }) : null,
        h('span', null, c.name))));
      const rows = E().subsRows({ subsFeed: st.items, liked: core.liked }, P, S());
      const parts = [];
      if (channels.length) parts.push(strip);
      parts.push(h('div', { class: 'yf-rows' }, rows.map((r) => YF.ui.row(r))));
      parts.push(h('div', { class: 'yf-page-head', style: { marginTop: '12px' } }, h('h2', { class: 'yf-page-title', style: { fontSize: 'clamp(20px, 1.8vw, 30px)' } }, 'Everything New')));
      parts.push(YF.ui.infiniteGrid(
        { items: YF.app.score(st.items), continuation: st.continuation },
        (tok) => YF.api.continueFeed(tok).then((r) => ({ ...r, items: YF.app.score(r.items) })),
      ));
      body.replaceChildren(...parts);
    }

    function renderGrouped(mode) {
      const now = Date.now();
      const all = YF.app.score(st.items);
      const unwatchedOnly = !!setting('subsUnwatched');
      const list = unwatchedOnly ? all.filter((v) => !isWatched(v)) : all;
      const groups = new Map();
      for (const v of list) {
        const b = mode === 'channel'
          ? { key: E().chKey(v) || v.channel, label: v.channel || 'Unknown channel', order: -(v.ageDays ?? 9999) }
          : bucketOf(v, mode, now);
        if (!groups.has(b.key)) groups.set(b.key, { ...b, items: [] });
        const g = groups.get(b.key);
        g.items.push(v);
        if (mode === 'channel') g.order = Math.max(g.order, b.order); // most recent upload wins
      }
      const ordered = [...groups.values()].sort((a, b) => b.order - a.order);
      ordered.forEach((g) => g.items.sort((a, b) => (a.ageDays ?? 9999) - (b.ageDays ?? 9999)));

      const unwatched = all.filter((v) => !isWatched(v)).length;
      const oldest = Math.max(0, ...all.map((v) => v.ageDays || 0));
      summary.hidden = false;
      summary.textContent = `${plural(all.length, 'video')} from the last ${oldest < 1.5 ? 'day' : plural(Math.ceil(oldest), 'day')} · ${unwatched} unwatched`;

      const parts = [];
      if (!ordered.length) {
        parts.push(h('div', { class: 'yf-empty' }, h('h3', null, unwatchedOnly ? 'All caught up' : 'Nothing new'),
          unwatchedOnly ? 'You\'ve watched everything your channels posted in this period.' : 'Your channels haven\'t posted anything here yet.'));
      } else if (mode === 'channel') {
        parts.push(h('div', { class: 'yf-rows' }, ordered.map((g) => YF.ui.row({
          id: `g-${g.key}`, title: g.label, count: countLabel(g.items), channelId: g.items[0].channelId, avatar: g.items[0].avatar, items: g.items,
        }))));
      } else {
        parts.push(...ordered.map((g) => h('section', { class: 'yf-group' },
          h('div', { class: 'yf-group-head' },
            h('h2', { class: 'yf-group-title' }, g.label),
            h('span', { class: 'yf-group-count' }, countLabel(g.items))),
          h('div', { class: 'yf-grid-wrap' }, YF.ui.grid(g.items, { meta: true, source: `subs-${mode}` })))));
      }
      if (st.continuation) {
        const more = h('button', { class: 'yf-ghost yf-more-btn', onclick: () => loadOlder(more) }, 'Show older videos');
        parts.push(h('div', { class: 'yf-more-wrap' }, more));
      }
      const scroll = YF.app.root ? YF.app.root.scrollTop : 0;
      body.replaceChildren(...parts);
      if (YF.app.root) YF.app.root.scrollTop = scroll;
      YF.ui.relayout();
    }

    function countLabel(items) {
      const left = items.filter((v) => !isWatched(v)).length;
      return left === items.length ? plural(items.length, 'video') : `${plural(items.length, 'video')} · ${left} unwatched`;
    }

    async function loadOlder(btn) {
      if (st.loading || !st.continuation) return;
      st.loading = true;
      btn.textContent = 'Loading…';
      btn.disabled = true;
      try {
        for (let i = 0; i < 2 && st.continuation; i++) {
          const r = await YF.api.continueFeed(st.continuation);
          st.items = U.dedupe(st.items.concat(r.items));
          st.continuation = r.continuation;
        }
      } catch (e) { YF.log('older subs failed', e); st.continuation = null; }
      st.loading = false;
      if (el.isConnected) render();
    }

    (async () => {
      const [core, feed] = await Promise.all([
        coreData(),
        cached('subsfeed', 10 * MIN, () => YF.api.subsFeed(3)),
      ]);
      YF.app.setProfile(core);
      st.core = core;
      st.items = feed.items;
      st.continuation = feed.continuation;
      if (!core.subs.length && !feed.items.length) {
        bar.replaceChildren();
        body.replaceChildren(h('div', { class: 'yf-empty' }, h('h3', null, 'No subscriptions yet'), 'Sign in to YouTube and subscribe to a few channels. Their newest videos will collect here.'));
        return;
      }
      render();
    })().catch((err) => { console.error('[youflix]', err); body.replaceChildren(YF.ui.errorBox(err, () => YF.actions.refresh())); });
    return el;
  }

  // ---------------- Continue Watching (+ History) ----------------
  function cont(view) {
    const history = view === 'history';
    const body = h('div', null, YF.ui.skeletonRows(2, false));
    const seg = h('div', { class: 'yf-seg', role: 'tablist' },
      [['progress', 'In progress'], ['history', 'History']].map(([id, label]) => h('button', {
        class: `yf-seg-btn${(history ? 'history' : 'progress') === id ? ' on' : ''}`, role: 'tab',
        'aria-selected': String((history ? 'history' : 'progress') === id),
        onclick: () => YF.app.show('cont', id),
      }, label)));
    const el = h('div', { class: 'yf-page flush' },
      h('div', { class: 'yf-page-head' },
        h('h1', { class: 'yf-page-title' }, history ? 'History' : 'Continue Watching'),
        seg,
        h('div', { class: 'yf-page-sub' }, history
          ? 'Everything you\'ve watched, newest first, from your YouTube history on any device.'
          : 'Everything you started and didn\'t finish. Done with one? Mark it as watched (✓) and it leaves this list.')),
      body);
    if (history) historyView(body);
    else progressView(body);
    return el;
  }

  function progressView(body) {
    (async () => {
      const [hist, wl, core] = await Promise.all([
        cached('history', 5 * MIN, () => YF.api.history(3)).catch(() => ({ items: [] })),
        cached('watchlater', 10 * MIN, () => YF.api.watchLater()).catch(() => ({ items: [] })),
        coreData().catch(() => null),
      ]);
      if (core) YF.app.setProfile(core);
      const list = E().continueList(S(), hist.items);
      const parts = [];
      if (list.length) {
        parts.push(h('div', { class: 'yf-grid-wrap', style: { marginBottom: '3.4vw' } },
          h('div', { class: 'yf-grid' }, YF.app.score(list).map((v) => YF.ui.tile(v, { kind: 'continue', source: 'cw' })))));
      } else {
        parts.push(h('div', { class: 'yf-empty', style: { margin: '4vh auto 8vh' } }, h('h3', null, 'You\'re all caught up'),
          'Stop a video partway through and it waits for you here, right where you left off.'));
      }
      const rows = [];
      const ml = Object.values(S().mylist).sort((a, b) => b.at - a.at).map((e) => e.meta);
      if (ml.length) rows.push({ id: 'mylist', title: 'My List', items: ml });
      if (wl.items.length) rows.push({ id: 'wl', title: 'Watch Later', items: wl.items });
      const again = E().watchAgain(S(), hist.items);
      if (again.length) rows.push({ id: 'again', title: 'Watch It Again', items: again.slice(0, 30) });
      if (rows.length) parts.push(h('div', { class: 'yf-rows' }, rows.map((r) => YF.ui.row({ ...r, items: YF.app.score(r.items) }))));
      body.replaceChildren(...parts);
    })().catch((err) => { console.error('[youflix]', err); body.replaceChildren(YF.ui.errorBox(err, () => YF.actions.refresh())); });
  }

  // History in YouTube's own day sections, loading older days as you scroll.
  function historyView(body) {
    const groups = new Map();
    const wrap = h('div', { class: 'yf-history' });
    const sentinel = h('div', { class: 'yf-sentinel' });
    const spinner = h('div', { class: 'yf-loading-more', hidden: true }, h('div', { class: 'yf-spin' }));
    const seen = new Set();
    let next = null;
    let busy = false;

    function add(sections) {
      for (const sec of sections) {
        const title = sec.title || 'Earlier';
        let g = groups.get(title);
        if (!g) {
          g = { grid: h('div', { class: 'yf-grid' }) };
          groups.set(title, g);
          wrap.append(h('section', { class: 'yf-group' },
            h('div', { class: 'yf-group-head' }, h('h2', { class: 'yf-group-title' }, title)),
            h('div', { class: 'yf-grid-wrap' }, g.grid)));
        }
        const fresh = sec.items.filter((v) => !seen.has(v.id) && seen.add(v.id));
        g.grid.append(...fresh.map((v) => YF.ui.tile(v, { meta: true, noQuick: true, source: 'history' })));
      }
    }

    // Signed out: what you watched in this browser.
    function localSections() {
      const byDay = new Map();
      Object.values(S().progress).filter((p) => p.d && p.title).sort((a, b) => b.at - a.at).forEach((p) => {
        const label = dayLabel(p.at);
        if (!byDay.has(label)) byDay.set(label, []);
        byDay.get(label).push({
          id: p.id, title: p.title, channel: p.channel, channelId: p.channelId, thumb: p.thumb || U.thumbFor(p.id, 'hq720'),
          duration: p.d, progress: U.clamp(p.t / p.d, 0, 1), views: null, ageDays: null, live: false,
        });
      });
      return [...byDay.entries()].map(([title, items]) => ({ title, items }));
    }

    async function more() {
      if (busy || !next || !sentinel.isConnected) return;
      busy = true;
      spinner.hidden = false;
      try {
        const r = await YF.api.historySections(next);
        next = r.continuation;
        add(r.sections);
      } catch (e) { YF.log('history more failed', e); next = null; }
      busy = false;
      spinner.hidden = true;
      if (next && sentinel.getBoundingClientRect().top < window.innerHeight + 900) requestAnimationFrame(more);
    }

    YF.api.historySections().then((r) => {
      let sections = r.sections;
      next = r.continuation;
      if (!sections.length) { sections = localSections(); next = null; }
      if (!sections.length) {
        body.replaceChildren(h('div', { class: 'yf-empty' }, h('h3', null, 'No history yet'),
          'Videos you watch show up here. Sign in to YouTube to see your history from every device.'));
        return;
      }
      add(sections);
      body.replaceChildren(wrap, spinner, sentinel);
      const io = new IntersectionObserver(() => more(), { root: YF.app.root, rootMargin: '900px' });
      requestAnimationFrame(() => io.observe(sentinel));
    }).catch((err) => { console.error('[youflix]', err); body.replaceChildren(YF.ui.errorBox(err, () => YF.app.show('cont', 'history'))); });
  }

  // ---------------- Liked ----------------
  function liked() {
    const body = h('div', null, YF.ui.skeletonRows(2, false));
    const el = h('div', { class: 'yf-page flush' },
      h('div', { class: 'yf-page-head' },
        h('h1', { class: 'yf-page-title' }, 'Liked Videos'),
        h('div', { class: 'yf-page-sub' }, 'Everything you\'ve liked on YouTube, newest first. Like or love a video in the player and it lands here.')),
      body);
    const loved = Object.values(S().feedback).filter((f) => f.v === 2 && f.meta && f.meta.title)
      .sort((a, b) => b.at - a.at).map((f) => f.meta);
    YF.api.feed('VLLL', 1).then((r) => {
      const parts = [];
      if (loved.length) {
        parts.push(h('div', { class: 'yf-rows', style: { paddingBottom: '0' } },
          YF.ui.row({ id: 'loved', title: 'Loved', items: loved.slice(0, 40) })));
      }
      if (r.items.length) {
        if (loved.length) parts.push(h('div', { class: 'yf-page-head', style: { marginTop: '4px' } }, h('h2', { class: 'yf-page-title', style: { fontSize: 'clamp(20px, 1.8vw, 30px)' } }, 'All Liked Videos')));
        parts.push(YF.ui.infiniteGrid(r, (tok) => YF.api.continueFeed(tok), { meta: true, noQuick: true, source: 'liked' }));
      } else if (!loved.length) {
        parts.push(h('div', { class: 'yf-empty' }, h('h3', null, 'No liked videos yet'),
          'Rate a video with a thumbs up or “Love this!” (in the player when you pause, or on any title) and it shows up here. Sign in to YouTube to see likes from every device.'));
      }
      body.replaceChildren(...parts);
    }).catch((err) => { console.error('[youflix]', err); body.replaceChildren(YF.ui.errorBox(err, () => YF.app.show('liked'))); });
    return el;
  }

  // ---------------- Search ----------------
  const SEARCH_FILTERS = [
    { key: 'date', label: 'Uploaded', options: [['Any time', 0], ['Last hour', 1], ['Today', 2], ['This week', 3], ['This month', 4], ['This year', 5]] },
    { key: 'length', label: 'Length', options: [['Any', 0], ['Under 4 min', 1], ['4–20 min', 3], ['Over 20 min', 2]] },
    { key: 'sort', label: 'Sort', options: [['Relevance', 0], ['Newest', 2], ['Most viewed', 3], ['Top rated', 1]] },
  ];
  const searchState = { date: 0, length: 0, sort: 0 };
  // Upload-date window in days per filter value; anything outside it is dropped
  // (with a day's slack for "1 week ago"-style rounding) in case YouTube mixes in extras.
  const DATE_WINDOW = { 1: 1 / 24, 2: 1, 3: 7, 4: 31, 5: 366 };
  const withinWindow = (items) => {
    const max = DATE_WINDOW[searchState.date];
    return max ? items.filter((v) => v.live || v.ageDays == null || v.ageDays <= max + 1) : items;
  };

  function search(q) {
    Object.assign(searchState, { date: 0, length: 0, sort: 0 }); // a new query starts unfiltered, like YouTube
    const body = h('div', null, YF.ui.skeletonRows(2, false));
    const bar = h('div', { class: 'yf-filters' });
    const el = h('div', { class: 'yf-page flush' },
      h('div', { class: 'yf-page-head' }, h('h1', { class: 'yf-page-title', style: { fontSize: 'clamp(20px, 1.8vw, 30px)', fontWeight: '400', color: '#b3b3b3' } },
        'Results for ', h('span', { style: { color: '#fff', fontWeight: '700' } }, `“${q}”`))),
      bar, body);

    function paintBar() {
      bar.replaceChildren(...SEARCH_FILTERS.map((g) => h('div', { class: 'yf-filter-group', role: 'group', 'aria-label': g.label },
        h('span', { class: 'yf-filter-label' }, g.label),
        g.options.map(([label, val]) => h('button', {
          class: `ym-chip${searchState[g.key] === val ? ' on' : ''}`,
          'aria-pressed': String(searchState[g.key] === val),
          onclick: () => { if (searchState[g.key] !== val) { searchState[g.key] = val; paintBar(); load(); } },
        }, label)))));
    }

    let run = 0;
    function load() {
      const mine = ++run;
      body.replaceChildren(...YF.ui.skeletonRows(2, false));
      YF.api.search(q, YF.api.searchParams(searchState)).then((r) => {
        if (mine !== run) return;
        if (!withinWindow(r.items).length) {
          body.replaceChildren(h('div', { class: 'yf-empty' }, h('h3', null, 'No matches'),
            `Nothing came back for “${q}” with these filters. Try widening them, or another title, channel or topic.`));
          return;
        }
        body.replaceChildren(YF.ui.infiniteGrid(
          { items: withinWindow(YF.app.score(r.items)), continuation: r.continuation },
          (tok) => YF.api.continueFeed(tok, 'search').then((x) => ({ ...x, items: withinWindow(YF.app.score(x.items)) })),
          { meta: true },
        ));
      }).catch((err) => { if (mine === run) body.replaceChildren(YF.ui.errorBox(err, load)); });
    }
    paintBar();
    load();
    return el;
  }

  // ---------------- Channel ----------------
  function channel({ id, name }) {
    const body = h('div', null, YF.ui.skeletonRows(2, false));
    const head = h('div', { class: 'yf-page-head' }, h('h1', { class: 'yf-page-title' }, name || 'Channel'));
    const el = h('div', { class: 'yf-page flush' }, head, body);
    YF.api.channel(id).then((r) => {
      const blocked = !!S().blocked[id];
      head.replaceChildren(h('div', { class: 'yf-chan-head' },
        r.info.avatar ? h('img', { src: r.info.avatar, alt: '' }) : null,
        h('div', null,
          h('h1', { class: 'yf-page-title' }, r.info.name || name),
          r.info.desc ? h('p', null, r.info.desc) : null,
          h('div', { class: 'yf-chan-actions' },
            h('a', { class: 'yf-ghost', href: `https://www.youtube.com/channel/${encodeURIComponent(id)}`, onclick: (e) => { e.preventDefault(); YF.actions.openNative(`/channel/${id}`); } }, 'Open on YouTube'),
            h('button', { class: 'yf-ghost', onclick: (e) => {
              if (S().blocked[id]) { YF.store.unblockChannel(id); e.currentTarget.textContent = 'Don\'t recommend'; YF.ui.toast(`${r.info.name} can be recommended again`); }
              else { YF.actions.blockChannel({ channelId: id, channel: r.info.name }); e.currentTarget.textContent = 'Recommend again'; }
            } }, blocked ? 'Recommend again' : 'Don\'t recommend')))));
      body.replaceChildren(r.items.length
        ? YF.ui.infiniteGrid(
          { items: YF.app.score(r.items), continuation: r.continuation },
          (tok) => YF.api.continueFeed(tok).then((x) => {
            x.items.forEach((v) => { v.channel = v.channel || r.info.name; v.channelId = v.channelId || id; v.avatar = v.avatar || r.info.avatar; });
            return { ...x, items: YF.app.score(x.items) };
          }))
        : h('div', { class: 'yf-empty' }, 'This channel has no regular videos.'));
    }).catch((err) => body.replaceChildren(YF.ui.errorBox(err)));
    return el;
  }

  YF.pages = { home, subs, cont, liked, search, channel, refreshContinueRow, coreData, dayLabel };
})();

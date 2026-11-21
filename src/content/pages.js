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

  // ---------------- Subscriptions ----------------
  function subs() {
    const body = h('div', null, YF.ui.skeletonRows(3, false));
    const el = h('div', { class: 'yf-page flush' },
      h('div', { class: 'yf-page-head' }, h('h1', { class: 'yf-page-title' }, 'Subscriptions')),
      body);
    (async () => {
      const [core, feed] = await Promise.all([
        coreData(),
        cached('subsfeed', 10 * MIN, () => YF.api.subsFeed(3)),
      ]);
      const P = YF.app.setProfile(core);
      const channels = core.subs.slice().sort((a, b) => (b.hasNew ? 1 : 0) - (a.hasNew ? 1 : 0));
      const strip = h('div', { class: 'yf-chstrip' }, channels.map((c) => h('div', { class: 'yf-ch', title: c.name, onclick: () => YF.actions.openChannel(c.id, c.name) },
        c.avatar ? h('img', { src: c.avatar, alt: '', loading: 'lazy' }) : h('div', { class: 'yf-ch-ph' }),
        c.hasNew ? h('i', { class: 'yf-dot', title: 'New videos' }) : null,
        h('span', null, c.name))));
      const rows = E().subsRows({ subsFeed: feed.items, liked: core.liked }, P, S());
      const parts = [];
      if (channels.length) parts.push(strip);
      else if (!feed.items.length) {
        body.replaceChildren(h('div', { class: 'yf-empty' }, h('h3', null, 'No subscriptions yet'), 'Sign in to YouTube and subscribe to a few channels. Their newest videos will collect here.'));
        return;
      }
      const rowsEl = h('div', { class: 'yf-rows' }, rows.map((r) => YF.ui.row(r)));
      parts.push(rowsEl);
      parts.push(h('div', { class: 'yf-page-head', style: { marginTop: '12px' } }, h('h2', { class: 'yf-page-title', style: { fontSize: 'clamp(20px, 1.8vw, 30px)' } }, 'Everything New')));
      parts.push(YF.ui.infiniteGrid(
        { items: YF.app.score(feed.items), continuation: feed.continuation },
        (tok) => YF.api.continueFeed(tok).then((r) => ({ ...r, items: YF.app.score(r.items) })),
      ));
      body.replaceChildren(...parts);
    })().catch((err) => { console.error('[youflix]', err); body.replaceChildren(YF.ui.errorBox(err, () => YF.actions.refresh())); });
    return el;
  }

  // ---------------- Continue Watching ----------------
  function cont() {
    const body = h('div', null, YF.ui.skeletonRows(2, false));
    const el = h('div', { class: 'yf-page flush' },
      h('div', { class: 'yf-page-head' },
        h('h1', { class: 'yf-page-title' }, 'Continue Watching'),
        h('div', { class: 'yf-page-sub' }, 'Everything you started and didn\'t finish, from this browser and your YouTube history on any device.')),
      body);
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

  YF.pages = { home, subs, cont, search, channel, refreshContinueRow, coreData };
})();

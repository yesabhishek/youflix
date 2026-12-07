// Youflix recommendation engine.
//
// 1. A taste profile is *derived* on every load from raw signals (nothing is
//    incrementally mutated, so it can't drift):
//      subscriptions, liked videos, YouTube watch history, local watch progress
//      (completion-weighted), thumbs up/down, clicks, My List, blocked channels.
//    Each signal adds weight to its channel and to the title/keyword tokens
//    (unigrams + bigrams), with exponential time decay.
// 2. Candidates from every source (YouTube's home feed, subscriptions, related
//    videos of what you watched, topic searches, category hubs) are pooled and
//    scored: channel affinity + TF-IDF topic match + freshness + popularity +
//    YouTube's own ranking prior + duration fit − impression fatigue − already
//    watched, plus a little exploration noise.
// 3. Rows are filled with an MMR-style diversity pass (caps per channel,
//    penalises near-duplicate titles) and de-duplicated across the page.
(() => {
  const YF = window.YF;
  const U = YF.util;
  const DAY = 864e5;

  const chKey = (v) => (v && (v.channelId || (v.channel ? `n:${String(v.channel).toLowerCase()}` : null))) || null;
  const decay = (at, halfLifeDays = 30) => (at ? Math.pow(0.5, Math.max(0, (Date.now() - at) / DAY) / halfLifeDays) : 0.5);
  const rankDecay = (i, half = 40) => Math.pow(0.5, i / half);

  function tokensOf(v) {
    if (!v._tok) v._tok = U.tokenize(`${v.title || ''} ${(v.keywords || []).join(' ')}`);
    return v._tok;
  }
  function tokenSet(v) {
    if (!v._tset) v._tset = new Set(tokensOf(v).filter((t) => !t.includes(' ')));
    return v._tset;
  }
  function jaccard(a, b) {
    if (!a.size || !b.size) return 0;
    let inter = 0;
    for (const x of a) if (b.has(x)) inter++;
    return inter / (a.size + b.size - inter);
  }

  // ---------------- profile ----------------
  function buildProfile(sig) {
    const { subs = [], liked = [], history = [], state } = sig;
    const ch = new Map();
    const tok = new Map();
    const durs = [];
    let evidence = 0;

    const addCh = (key, name, w) => {
      if (!key || !w) return;
      const e = ch.get(key) || { w: 0, name: '' };
      e.w += w;
      if (name && !e.name) e.name = name;
      ch.set(key, e);
    };
    const disp = new Map(); // lowercase word -> Map(original form -> count)
    const docs = new Map(); // token -> number of distinct videos it appeared in
    const docSeen = new Set();
    const addTok = (toks, w, title, id) => {
      if (!w) return;
      for (const t of toks) {
        tok.set(t, (tok.get(t) || 0) + w * (t.includes(' ') ? 1.3 : 1));
        const dk = `${t}\u0000${id || title}`;
        if (w > 0 && !docSeen.has(dk)) { docSeen.add(dk); docs.set(t, (docs.get(t) || 0) + 1); }
      }
      if (title && w > 0) {
        for (const form of String(title).match(/[\p{L}\p{N}]+/gu) || []) {
          const k = form.toLowerCase();
          if (!disp.has(k)) disp.set(k, new Map());
          const m = disp.get(k);
          m.set(form, (m.get(form) || 0) + 1);
        }
      }
    };

    const subIds = new Set();
    subs.forEach((c, i) => { subIds.add(c.id); addCh(c.id, c.name, 1.5 + 1.0 * rankDecay(i, 25)); });

    liked.forEach((v, i) => {
      const w = rankDecay(i, 50);
      addCh(chKey(v), v.channel, 2.5 * w);
      addTok(tokensOf(v), 1.2 * w, v.title, v.id);
      evidence++;
    });

    const progress = state.progress || {};
    history.forEach((v, i) => {
      if (progress[v.id]) return; // counted below with better data
      const w = rankDecay(i, 60);
      const c = v.progress == null ? 0.5 : v.progress;
      addCh(chKey(v), v.channel, (0.6 + 1.2 * c) * w);
      addTok(tokensOf(v), (0.3 + 0.9 * c) * w, v.title, v.id);
      if (v.duration) durs.push([v.duration, w]);
      evidence++;
    });

    for (const p of Object.values(progress)) {
      if (!p.d || p.d < 61 || p.live) continue;
      const c = Math.min(1, p.t / p.d);
      const w = decay(p.at, 30);
      const key = chKey(p);
      if (p.t < 45 && c < 0.1) { addCh(key, p.channel, -0.4 * w); continue; } // bounced
      addCh(key, p.channel, (1 + 2.5 * c) * w);
      addTok(tokensOf(p), (0.5 + 1.5 * c) * w, p.title, p.id);
      durs.push([p.d, w]);
      evidence++;
    }

    for (const f of Object.values(state.feedback || {})) {
      const m = f.meta || {};
      const w = decay(f.at, 120);
      // "I like this" = 1, "Love this!" = 2 (counts nearly twice as much).
      if (f.v > 0) { const k = f.v >= 2 ? 1.75 : 1; addCh(chKey(m), m.channel, 4 * k * w); addTok(tokensOf(m), 2 * k * w, m.title, m.id); }
      else { addCh(chKey(m), m.channel, -5 * w); addTok(tokensOf(m), -1.2 * w); }
      evidence++;
    }
    for (const c of Object.values(state.clicks || {})) {
      const m = c.meta || {};
      const w = decay(c.at, 21);
      addCh(chKey(m), m.channel, 0.6 * w);
      addTok(tokensOf(m), 0.35 * w);
    }
    for (const e of Object.values(state.mylist || {})) {
      const m = e.meta || {};
      addCh(chKey(m), m.channel, 1.2);
      addTok(tokensOf(m), 0.8, m.title, m.id);
    }
    for (const [key, b] of Object.entries(state.blocked || {})) ch.set(key, { w: -1000, name: b.name || '' });

    // Weighted median duration (log space) => preferred video length.
    let prefDur = 900;
    if (durs.length >= 3) {
      durs.sort((a, b) => a[0] - b[0]);
      const total = durs.reduce((s, d) => s + d[1], 0);
      let acc = 0;
      for (const [d, w] of durs) { acc += w; if (acc >= total / 2) { prefDur = d; break; } }
    }

    return { ch, tok, docs, disp, prefDur, subIds, evidence };
  }

  // "diy woodworking" -> "DIY Woodworking", using how your own titles spell it.
  function label(t, P) {
    return t.split(' ').map((w) => {
      // Keep short acronyms (DIY, NBA, GTA) when your titles always write them in caps.
      const forms = P && P.disp && P.disp.get(w);
      if (forms && w.length <= 3) {
        const all = [...forms.keys()];
        const caps = all.find((f) => f === f.toUpperCase() && /\p{L}/u.test(f));
        const titled = all.some((f) => f !== f.toUpperCase() && f !== f.toLowerCase());
        if (caps && !titled) return caps; // lowercase forms are usually #hashtags
      }
      return U.titleCase(w);
    }).join(' ');
  }

  // ---------------- scoring ----------------
  function watchedFrac(v, state) {
    const p = state.progress && state.progress[v.id];
    let f = p && p.d ? p.t / p.d : 0;
    if (v.progress != null) f = Math.max(f, v.progress);
    return f;
  }

  function scoreAll(items, P, state) {
    const pool = U.dedupe(items);
    const df = new Map();
    for (const v of pool) for (const t of tokensOf(v)) df.set(t, (df.get(t) || 0) + 1);
    const N = Math.max(10, pool.length);
    const out = [];
    for (const v of pool) {
      const key = chKey(v);
      const che = key ? P.ch.get(key) : null;
      const chA = che ? che.w : 0;
      if (chA <= -500) continue; // blocked channel
      const fb = state.feedback && state.feedback[v.id];
      if (fb && fb.v < 0) continue;
      if (state.dismissed && state.dismissed[v.id]) continue; // "Not interested"

      const chS = Math.tanh(chA / 4);
      let topic = 0, best = null, bestW = 0, bestBi = null, bestBiW = 0;
      const toks = tokensOf(v);
      for (const t of toks) {
        const w = P.tok.get(t);
        if (!w) continue;
        const c = w * Math.log(1 + N / (1 + (df.get(t) || 0)));
        topic += c;
        if (c > bestW) { bestW = c; best = t; }
        if (t.includes(' ') && c > bestBiW) { bestBiW = c; bestBi = t; }
      }
      if (bestBi && bestBiW >= 0.5 * bestW) best = bestBi; // phrases explain better than single words
      topic /= Math.sqrt(Math.max(3, toks.length));
      const topicS = Math.tanh(topic / 3);
      const fresh = v.ageDays == null ? 0.35 : Math.exp(-v.ageDays / 12);
      const pop = v.views == null ? 0.3 : U.clamp(Math.log10(v.views + 1) / 7, 0, 1);
      const prior = v.prior || 0;
      const durFit = v.duration ? Math.exp(-(Math.log(v.duration / P.prefDur) ** 2) / 1.5) : 0.5;
      const watched = watchedFrac(v, state);
      const imp = state.impr && state.impr[v.id];
      const clicked = state.clicks && state.clicks[v.id];
      const fatigue = imp && !clicked ? Math.min(1, imp.n / 6) : 0;

      let s = 1.15 * chS + 1.0 * topicS + 0.35 * fresh + 0.2 * pop + 0.5 * prior + 0.15 * durFit
        - 0.55 * fatigue + 0.12 * Math.random();
      if (fb && fb.v > 0) s += 0.3;
      if (watched > 0.9) s -= 1.5;
      if (v.live) s -= 0.1;

      v._s = s;
      v._chS = chS;
      v._topicS = topicS;
      v._watched = watched;
      v._why = reason(v, { chS, topicS, prior, fresh, best: best && label(best, P), isSub: P.subIds.has(v.channelId), feedback: fb });
      out.push(v);
    }
    // Percentile -> "match" score shown in the UI.
    const sorted = out.slice().sort((a, b) => a._s - b._s);
    sorted.forEach((v, i) => { v._match = Math.round(60 + 39 * (i / Math.max(1, sorted.length - 1))); });
    return out;
  }

  function reason(v, f) {
    if (f.feedback && f.feedback.v >= 2) return 'You loved this';
    if (f.feedback && f.feedback.v > 0) return 'You liked this';
    if (f.chS > 0.45 && 1.15 * f.chS >= f.topicS) return f.isSub ? `New from ${v.channel}, a channel you follow` : `Because you watch ${v.channel}`;
    if (f.topicS > 0.3 && f.best) return `Because you're into ${f.best}`;
    if (f.prior > 0.55) return 'Ranked highly on your YouTube home';
    if (f.fresh > 0.8) return 'New this week';
    return 'Something new to explore';
  }

  // ---------------- row filling ----------------
  function pick(items, n, opts = {}) {
    const { used, perChannel = 2, lambda = 0.35, filter, sort } = opts;
    const cand = items.filter((v) => v && v._s != null && !(used && used.has(v.id)) && (!filter || filter(v)));
    cand.sort(sort || ((a, b) => b._s - a._s));
    if (sort) { // pre-sorted rows (e.g. chronological): only enforce channel cap
      const out = [];
      const cc = new Map();
      for (const v of cand) {
        const k = chKey(v) || v.id;
        if ((cc.get(k) || 0) >= perChannel) continue;
        cc.set(k, (cc.get(k) || 0) + 1);
        out.push(v);
        if (out.length >= n) break;
      }
      if (used) out.forEach((v) => used.add(v.id));
      return out;
    }
    const out = [];
    const cc = new Map();
    while (out.length < n && cand.length) {
      let bi = -1, bv = -Infinity;
      const lim = Math.min(cand.length, 80);
      for (let i = 0; i < lim; i++) {
        const v = cand[i];
        const k = chKey(v) || v.id;
        const c = cc.get(k) || 0;
        if (c >= perChannel) continue;
        let sim = 0;
        for (let j = Math.max(0, out.length - 8); j < out.length; j++) sim = Math.max(sim, jaccard(tokenSet(v), tokenSet(out[j])));
        const val = v._s - lambda * sim - 0.25 * c;
        if (val > bv) { bv = val; bi = i; }
      }
      if (bi < 0) break;
      const [v] = cand.splice(bi, 1);
      out.push(v);
      const k = chKey(v) || v.id;
      cc.set(k, (cc.get(k) || 0) + 1);
    }
    if (used) out.forEach((v) => used.add(v.id));
    return out;
  }

  // Strongest interests that aren't just channel names.
  function topics(P, n = 2) {
    // Exclude whole channel names ("mkbhd", "actual space"), not every word in them.
    const chTok = new Set();
    [...P.ch.values()].sort((a, b) => b.w - a.w).slice(0, 80).forEach((c) => {
      const words = U.tokenize(c.name).filter((t) => !t.includes(' '));
      if (words.length === 1) chTok.add(words[0]);
      else if (words.length >= 2) chTok.add(`${words[0]} ${words[1]}`);
    });
    const list = [...P.tok.entries()]
      .filter(([t, w]) => w > 0.8 && !chTok.has(t) && (P.docs.get(t) || 0) >= 2)
      .sort((a, b) => b[1] - a[1]);
    const chosen = [];
    const usedWords = new Set();
    for (const [t, w] of list) {
      if (chosen.length >= 6) break;
      const words = t.split(' ');
      if (words.some((x) => usedWords.has(x))) continue;
      let label = t;
      if (words.length === 1) {
        const bi = list.find(([t2, w2]) => t2.includes(' ') && t2.split(' ').includes(t) && w2 >= 0.45 * w && !t2.split(' ').some((x) => usedWords.has(x)));
        if (bi) label = bi[0];
      }
      chosen.push(label);
      label.split(' ').forEach((x) => usedWords.add(x));
    }
    // Rotate daily so the topic rows don't feel static.
    if (chosen.length <= n) return chosen;
    const head = chosen.slice(0, 1);
    const tail = chosen.slice(1);
    const rot = Math.floor(Date.now() / DAY) % tail.length;
    return head.concat(tail.slice(rot), tail.slice(0, rot)).slice(0, n);
  }

  // Recent things you actually watched, to seed "Because you watched".
  function seeds(state, history, n = 2) {
    const out = [];
    const chans = new Set();
    const push = (v) => {
      if (!v || !v.id || out.length >= n) return;
      const k = chKey(v);
      if (k && chans.has(k)) return;
      if (out.some((o) => o.id === v.id)) return;
      if (k) chans.add(k);
      out.push({ id: v.id, title: v.title, channel: v.channel, channelId: v.channelId });
    };
    Object.values(state.progress || {})
      .filter((p) => p.d > 120 && p.t / p.d > 0.35 && !p.live)
      .sort((a, b) => b.at - a.at)
      .forEach(push);
    Object.values(state.feedback || {}).filter((f) => f.v > 0).sort((a, b) => b.at - a.at).forEach((f) => push(f.meta));
    history.filter((v) => (v.progress == null ? 0.6 : v.progress) > 0.35).forEach(push);
    return out;
  }

  // ---------------- continue watching ----------------
  function continueList(state, history = []) {
    const m = new Map();
    for (const p of Object.values(state.progress || {})) {
      if (!p.d || p.d < 90 || p.live) continue;
      const c = p.t / p.d;
      if (c < 0.02 || c > 0.94 || p.d - p.t < 45) continue;
      m.set(p.id, { ...p, duration: p.d, progress: c, resumeAt: Math.floor(p.t), lastAt: p.at });
    }
    const now = Date.now();
    history.forEach((v, i) => {
      if (m.has(v.id) || v.progress == null || v.progress < 0.03 || v.progress > 0.94) return;
      if (v.live || (v.duration && v.duration < 90)) return;
      const local = state.progress && state.progress[v.id];
      if (local && local.d && local.t / local.d > 0.94) return; // finished here since
      m.set(v.id, { ...v, resumeAt: v.duration ? Math.floor(v.duration * v.progress) : 0, lastAt: now - (i + 1) * 3600e3 });
    });
    const hidden = state.hiddenCW || {};
    return [...m.values()]
      .filter((v) => !(hidden[v.id] && hidden[v.id] >= v.lastAt))
      .sort((a, b) => b.lastAt - a.lastAt);
  }

  function watchAgain(state, history = []) {
    const out = [];
    const seen = new Set();
    for (const p of Object.values(state.progress || {}).sort((a, b) => b.at - a.at)) {
      if (p.d && p.t / p.d > 0.94 && !seen.has(p.id)) { seen.add(p.id); out.push({ ...p, duration: p.d, progress: 1 }); }
    }
    const inProgress = new Set(continueList(state, history).map((v) => v.id));
    for (const v of history) {
      if (seen.has(v.id) || inProgress.has(v.id)) continue;
      if (v.progress != null && v.progress <= 0.94) continue;
      const local = state.progress && state.progress[v.id];
      if (local && local.d && local.t / local.d <= 0.94) continue;
      seen.add(v.id);
      out.push(v);
    }
    return out;
  }

  // ---------------- page compositions ----------------
  const notWatched = (state) => (v) => !(state.settings.hideWatched && v._watched > 0.9);

  // Phase A: data we have right away (home feed + subscriptions).
  function homeA(D, P, state) {
    D.home.forEach((v, i) => { v.prior = 1 - i / Math.max(24, D.home.length); });
    const scored = scoreAll([...D.home, ...D.subsFeed], P, state);
    const byId = new Map(scored.map((v) => [v.id, v]));
    const used = new Set();
    const ok = notWatched(state);
    const cw = continueList(state, D.history);
    cw.forEach((v) => used.add(v.id)); // already in progress: don't re-recommend

    const heroPool = pick(scored, 6, {
      perChannel: 1,
      filter: (v) => ok(v) && !used.has(v.id) && !v.live && (v.duration || 0) > 150 && (v.ageDays == null || v.ageDays <= 30),
    });
    const hero = heroPool.length ? heroPool[Math.floor(Math.random() * Math.min(3, heroPool.length))] : scored.find((v) => !used.has(v.id)) || null;
    if (hero) used.add(hero.id);

    const rows = [];
    if (cw.length) rows.push({ id: 'cw', title: 'Continue Watching', kind: 'continue', items: cw.slice(0, 20) });
    rows.push({ id: 'top', title: 'Top Picks for You', items: pick(scored, 20, { used, filter: ok }) });
    rows.push({
      id: 'subs-new',
      title: 'New from Your Subscriptions',
      items: pick(D.subsFeed.map((v) => byId.get(v.id)).filter(Boolean), 20, {
        used, perChannel: 2, filter: (v) => ok(v) && (v.ageDays == null || v.ageDays <= 7),
      }),
    });
    rows.push({ id: 'top10', title: 'Top 10 for You Today', kind: 'top10', items: pick(scored, 10, { used, perChannel: 1, filter: (v) => ok(v) && !v.live }) });
    const ml = Object.values(state.mylist || {}).sort((a, b) => b.at - a.at).map((e) => e.meta);
    if (ml.length) rows.push({ id: 'mylist', title: 'My List', items: ml.slice(0, 30) });
    return { hero, rows: rows.filter((r) => r.items.length >= (r.kind === 'continue' || r.id === 'mylist' ? 1 : 4)), used };
  }

  // Phase B: personalised fan-out (related, topic searches, hubs, gems, explore).
  function homeB(D, P, state, used) {
    const pools = [
      ...D.related.flatMap((r) => r.items),
      ...D.searches.flatMap((s) => s.items),
      ...D.hubs.flatMap((h) => h.shelves.flatMap((s) => s.items)),
      ...D.home, ...D.subsFeed,
    ];
    const scored = scoreAll(pools, P, state);
    const byId = new Map(scored.map((v) => [v.id, v]));
    const ok = notWatched(state);
    const from = (list) => list.map((v) => byId.get(v.id)).filter(Boolean);
    const rows = [];

    const relRows = D.related.map((r) => ({
      id: `rel-${r.seed.id}`,
      title: `Because You Watched ${r.seed.title}`,
      items: pick(from(r.items), 18, { used, perChannel: 3, filter: ok }),
    }));
    const searchRows = D.searches.map((s) => ({
      id: `topic-${s.topic}`,
      title: `Fresh in ${label(s.topic, P)}`,
      items: pick(from(s.items), 18, { used, perChannel: 2, filter: ok }),
    }));
    // Hub shelves ordered by how well they match you.
    const hubRows = D.hubs.flatMap((h) => h.shelves.map((s) => {
      const items = from(s.items);
      const fit = items.length ? items.reduce((a, v) => a + v._topicS + v._chS, 0) / items.length : -1;
      const label = s.title && s.title.length < 48 ? `${h.hub.name}: ${s.title}` : `Trending in ${h.hub.name}`;
      return { id: `hub-${h.hub.id}-${s.title}`, title: label, fit, raw: items };
    })).sort((a, b) => b.fit - a.fit);

    if (relRows[0]) rows.push(relRows[0]);
    if (searchRows[0]) rows.push(searchRows[0]);
    const hubTake = (k) => hubRows.splice(0, k).map((r) => ({ id: r.id, title: r.title, items: pick(r.raw, 18, { used, perChannel: 2, filter: ok }) }));
    rows.push(...hubTake(1));
    if (relRows[1]) rows.push(relRows[1]);
    if (searchRows[1]) rows.push(searchRows[1]);
    rows.push({
      id: 'gems',
      title: 'Hidden Gems for You',
      items: pick(scored, 18, { used, perChannel: 1, filter: (v) => ok(v) && v.views != null && v.views < 150000 && v._topicS > 0.15 }),
    });
    rows.push(...hubTake(2));
    rows.push({
      id: 'explore',
      title: 'Explore Something New',
      items: pick(scored, 18, { used, perChannel: 1, lambda: 0.6, filter: (v) => ok(v) && v._chS <= 0.05 }),
    });
    rows.push(...hubTake(3));
    return rows.filter((r) => r.items.length >= 5);
  }

  function subsRows(D, P, state) {
    const scored = scoreAll([...D.subsFeed, ...D.liked], P, state);
    const byId = new Map(scored.map((v) => [v.id, v]));
    const ok = notWatched(state);
    const feed = D.subsFeed.map((v) => byId.get(v.id)).filter(Boolean);
    const rows = [];
    rows.push({
      id: 'latest',
      title: 'Latest from Your Channels',
      items: pick(feed, 24, { perChannel: 3, filter: ok, sort: (a, b) => (a.ageDays ?? 999) - (b.ageDays ?? 999) }),
    });
    rows.push({ id: 'picked', title: 'Picked for You from Your Subscriptions', items: pick(feed, 20, { perChannel: 2, filter: ok }) });
    if (D.liked.length) rows.push({ id: 'liked', title: 'Your Liked Videos', items: D.liked.map((v) => byId.get(v.id) || v).slice(0, 40) });

    // One row per favourite channel that has several recent uploads.
    const groups = new Map();
    for (const v of feed) {
      const k = chKey(v);
      if (!k) continue;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(v);
    }
    [...groups.entries()]
      .filter(([, list]) => list.length >= 3)
      .sort((a, b) => ((P.ch.get(b[0]) || { w: 0 }).w - (P.ch.get(a[0]) || { w: 0 }).w))
      .slice(0, 6)
      .forEach(([k, list]) => rows.push({ id: `ch-${k}`, title: list[0].channel, channelId: list[0].channelId, avatar: list[0].avatar, items: list }));
    return rows.filter((r) => r.items.length >= 1);
  }

  // What the engine believes about you (for the "Your taste" panel).
  function explain(P) {
    const channels = [...P.ch.entries()]
      .filter(([, e]) => e.w > 0 && e.name)
      .sort((a, b) => b[1].w - a[1].w)
      .slice(0, 12)
      .map(([key, e]) => ({ key, name: e.name, w: e.w }));
    const ts = topics(P, 10);
    const negatives = [...P.ch.entries()].filter(([, e]) => e.w < -0.5 && e.name).map(([key, e]) => ({ key, name: e.name, blocked: e.w <= -500 }));
    return { channels, topics: ts.map((t) => ({ label: label(t, P), w: P.tok.get(t) || 0 })), negatives, evidence: P.evidence, prefDur: P.prefDur };
  }

  YF.engine = { chKey, label, buildProfile, scoreAll, pick, topics, seeds, continueList, watchAgain, homeA, homeB, subsRows, explain };
})();

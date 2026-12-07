// App shell: on/off lifecycle, routing on YouTube's SPA navigation, nav bar,
// and the user actions every component calls.
(() => {
  const YF = window.YF;
  const U = YF.util;
  const { h, icon } = U;
  const html = document.documentElement;
  const OVERLAY_PATHS = new Set(['/', '/feed/subscriptions']);

  // ---- earliest moment (document_start): avoid a flash of YouTube's home ----
  let earlyOn = true;
  try { earlyOn = localStorage.getItem('youflix:on') !== '0'; } catch {}
  if (earlyOn) {
    const p = location.pathname;
    if (p.startsWith('/shorts/')) {
      const id = p.split('/')[2];
      if (id) location.replace(`/watch?v=${encodeURIComponent(id)}`);
    }
    if (OVERLAY_PATHS.has(p)) html.classList.add('yf-on', 'yf-home');
  }

  let root = null;
  let main = null;
  let nav = null;
  let tab = null;
  let tabArg = null;
  let prevTab = 'home';
  let lastHref = '';
  let lastPath = '';
  let back = null;
  let leaveTimer = null;
  const MUSIC_TABS = new Set(['music', 'mdetail', 'mood', 'msearch']);
  const SEARCH_TABS = new Set(['search', 'msearch']);
  const isMusicTab = () => MUSIC_TABS.has(tab);

  const app = (YF.app = {
    root: null,
    core: null,
    profile: null,
    setProfile(core) {
      app.core = core;
      app.profile = YF.engine.buildProfile({ subs: core.subs, liked: core.liked, history: core.history, state: YF.store.state });
      return app.profile;
    },
    getProfile() {
      if (!app.profile) app.profile = app.core ? app.setProfile(app.core) : YF.engine.buildProfile({ state: YF.store.state });
      return app.profile;
    },
    invalidate() { app.profile = null; },
    show: (name, arg) => show(name, arg),
    // Attach match scores, drop blocked/disliked, keep the caller's order.
    score(items) {
      const list = U.dedupe(items || []);
      const kept = new Set(YF.engine.scoreAll(list, app.getProfile(), YF.store.state).map((v) => v.id));
      return list.filter((v) => kept.has(v.id));
    },
  });

  // ---------------- nav ----------------
  function pickAvatar(img) {
    let tries = 0;
    (function look() {
      const src = document.querySelector('#avatar-btn img#img, ytd-topbar-menu-button-renderer #avatar img, #avatar-btn img')?.getAttribute('src');
      if (src && !src.startsWith('data:')) { img.src = src; return; }
      if (++tries < 30) setTimeout(look, 700);
    })();
  }

  function buildNav() {
    const tabs = [['home', 'Home'], ['subs', 'Subscriptions'], ['cont', 'Continue Watching'], ['liked', 'Liked'], ['music', 'Music']];
    const tabEls = tabs.map(([id, label]) => h('a', { class: 'yf-tab', href: '#', dataset: { tab: id }, onclick: (e) => { e.preventDefault(); show(id); } }, label));
    const input = h('input', { type: 'text', placeholder: 'Titles, channels, topics', 'aria-label': 'Search YouTube', spellcheck: 'false', autocomplete: 'off' });
    const box = h('div', { class: 'yf-search' },
      h('button', { 'aria-label': 'Search', onclick: () => { box.classList.add('open'); input.focus(); } }, icon('search')),
      input);
    // On the Music tab the same box searches songs (and plays them audio-only).
    const searchTab = () => (isMusicTab() ? 'msearch' : 'search');
    const run = U.debounce(() => {
      const q = input.value.trim();
      if (q.length >= 2) show(searchTab(), q, { keepSearch: true });
      else if (!q && SEARCH_TABS.has(tab)) show(prevTab);
    }, 650);
    input.addEventListener('input', run);
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { const q = input.value.trim(); if (q) show(searchTab(), q, { keepSearch: true }); }
      if (e.key === 'Escape') { input.value = ''; input.blur(); box.classList.remove('open'); if (SEARCH_TABS.has(tab)) show(prevTab); }
    });
    app.setSearchHint = (music) => { input.placeholder = music ? 'Songs, albums, artists' : 'Titles, channels, topics'; };
    input.addEventListener('blur', () => { if (!input.value) box.classList.remove('open'); });
    app.focusSearch = () => { box.classList.add('open'); input.focus(); };
    app.clearSearch = () => { input.value = ''; box.classList.remove('open'); };

    const avatar = h('img', { class: 'yf-avatar', alt: '' });
    pickAvatar(avatar);
    const accountsEl = h('div', { class: 'yf-menu-accounts' });
    const menu = h('div', { class: 'yf-menu' },
      accountsEl,
      h('button', { onclick: () => YF.profiles.picker() }, icon('people'), 'Switch profile'),
      h('hr'),
      h('button', { onclick: () => YF.ui.tastePanel(app.getProfile()) }, icon('spark'), 'Your taste profile'),
      h('button', { onclick: () => YF.actions.refresh() }, icon('refresh'), 'Refresh recommendations'),
      h('hr'),
      h('button', { onclick: () => YF.actions.classic() }, icon('open'), 'Switch to classic YouTube'));
    const profile = h('div', { class: 'yf-profile', tabindex: '0', 'aria-label': 'Profile menu' }, avatar, icon('caret', 'yf-caret'), menu);
    let closeT;
    const fillAccounts = () => YF.profiles.menuSection(accountsEl);
    profile.addEventListener('mouseenter', () => { clearTimeout(closeT); profile.classList.add('open'); fillAccounts(); });
    profile.addEventListener('focusin', fillAccounts);
    profile.addEventListener('mouseleave', () => { closeT = setTimeout(() => profile.classList.remove('open'), 250); });
    profile.addEventListener('click', (e) => {
      if (e.target.closest('.yf-menu')) profile.classList.remove('open');
      else profile.classList.toggle('open');
    });

    return h('header', { class: 'yf-nav' },
      h('button', { class: 'yf-logo', title: 'Youflix home', 'aria-label': 'Youflix home', onclick: () => show('home') }, U.logo()),
      h('nav', { class: 'yf-tabs' }, tabEls),
      h('div', { class: 'yf-nav-right' }, box, profile));
  }

  // ---------------- overlay ----------------
  function mount() {
    if (root || !document.body) return;
    root = app.root = h('div', { id: 'yf-root', hidden: true });
    nav = buildNav();
    main = h('main', { class: 'yf-main' });
    root.append(nav, main, h('div', { class: 'yf-pop-layer' }), h('div', { class: 'yf-leave' }, h('div', { class: 'yf-spin' })));
    root.addEventListener('scroll', () => {
      nav.classList.toggle('solid', root.scrollTop > 8);
      YF.ui.closePop();
    }, { passive: true });
    // Keep YouTube's global hotkeys from firing while you use the overlay.
    root.addEventListener('keydown', (e) => e.stopPropagation());
    document.body.append(root);
    YF.ui.relayout();
  }

  function show(name, arg, { keepSearch } = {}) {
    if (!root) return;
    YF.ui.closePop();
    YF.ui.closeModal();
    YF.ui.stopPreviews();
    if (!SEARCH_TABS.has(name)) prevTab = name;
    if (!keepSearch && app.clearSearch) app.clearSearch();
    tab = name;
    tabArg = arg;
    const navTab = MUSIC_TABS.has(name) ? 'music' : name;
    nav.querySelectorAll('.yf-tab').forEach((t) => t.classList.toggle('on', t.dataset.tab === navTab));
    root.dataset.tab = navTab;
    if (app.setSearchHint) app.setSearchHint(navTab === 'music');
    const page = name === 'home' ? YF.pages.home()
      : name === 'subs' ? YF.pages.subs()
        : name === 'cont' ? YF.pages.cont(arg)
          : name === 'liked' ? YF.pages.liked()
            : name === 'music' ? YF.music.page()
              : name === 'mdetail' ? YF.music.detailPage(arg)
                : name === 'mood' ? YF.music.moodPage(arg)
                  : name === 'msearch' ? YF.music.searchPage(arg)
                    : name === 'search' ? YF.pages.search(arg)
                      : YF.pages.channel(arg);
    main.replaceChildren(page);
    root.scrollTop = 0;
    nav.classList.remove('solid');
  }

  function pauseNativeVideos() {
    document.querySelectorAll('video').forEach((v) => { if (!v.paused) v.pause(); });
  }

  function showOverlay(path) {
    mount();
    if (!root) return;
    html.classList.add('yf-home');
    const wasHidden = root.hidden;
    root.hidden = false;
    root.classList.remove('yf-leaving');
    pauseNativeVideos();
    const want = path === '/feed/subscriptions' ? 'subs' : null;
    if (!tab) show(want || 'home');
    else if (want && tab !== want && lastPath !== path) show(want);
    else if (wasHidden) {
      // Back from a video: make sure Continue Watching reflects it.
      if (tab === 'cont' || tab === 'liked') show(tab, tabArg);
      else if (tab === 'home') YF.pages.refreshContinueRow(main);
    }
    YF.ui.relayout();
  }

  function hideOverlay() {
    html.classList.remove('yf-home');
    if (!root) return;
    if (!root.hidden) {
      YF.ui.closePop();
      YF.ui.closeModal();
      YF.ui.stopPreviews();
    }
    root.hidden = true;
    root.classList.remove('yf-leaving');
  }

  function ensureBack(on) {
    if (!on) { if (back) back.remove(); back = null; return; }
    if (back && back.isConnected) return;
    if (!document.body) return;
    back = h('button', { id: 'yf-back', title: 'Back to Youflix', 'aria-label': 'Back to Youflix', onclick: () => YF.actions.goHome() }, icon('back'), U.logo());
    document.body.append(back);
  }

  function teardown() {
    html.classList.remove('yf-on', 'yf-home', 'yf-watch', 'yf-focus');
    if (root) {
      YF.ui.stopPreviews();
      YF.ui.closeModal();
      root.remove();
    }
    root = app.root = null;
    main = nav = null;
    tab = null;
    YF.watch.exit();
    YF.cinema.exit();
    ensureBack(false);
  }

  function route() {
    const S = YF.store.settings();
    if (!S.enabled) return teardown();
    const path = location.pathname;
    if (path.startsWith('/shorts/')) {
      const id = path.split('/')[2];
      if (id) location.replace(`/watch?v=${encodeURIComponent(id)}`);
      return;
    }
    html.classList.add('yf-on');
    html.classList.toggle('yf-focus', !!S.watchFocus);
    html.classList.toggle('yf-watch', path === '/watch');
    if (OVERLAY_PATHS.has(path)) showOverlay(path);
    else hideOverlay();
    if (path === '/watch') { YF.watch.enter(); YF.cinema.enter(); }
    else { YF.watch.exit(); YF.cinema.exit(); }
    ensureBack(!OVERLAY_PATHS.has(path));
    lastPath = path;
  }

  function onMaybeNavigated() {
    if (location.href === lastHref) return;
    lastHref = location.href;
    route();
  }

  // YouTube occasionally rewrites <html> attributes; keep our state applied.
  function maintain() {
    onMaybeNavigated();
    if (!YF.store.settings().enabled) return;
    if (!html.classList.contains('yf-on')) route();
    if (root && !root.hidden) {
      if (!html.classList.contains('yf-home')) html.classList.add('yf-home');
      if (!root.isConnected && document.body) document.body.append(root);
      pauseNativeVideos(); // e.g. the miniplayer keeps playing under us
    }
  }

  // ---------------- actions ----------------
  function removeTiles(selector) {
    if (!root) return;
    root.querySelectorAll(selector).forEach((t) => t.remove());
    YF.ui.relayout();
  }

  YF.actions = {
    play(v, { source, list, index } = {}) {
      YF.store.recordClick(v);
      let t = list ? 0 : v.resumeAt || 0;
      const local = YF.store.progressOf(v.id);
      if (!list && !t && local && local.d && local.t > 15 && local.t / local.d < 0.94) t = local.t;
      if (t) t = Math.max(0, Math.floor(t) - 3);
      let url = `/watch?v=${encodeURIComponent(v.id)}${t ? `&t=${t}s` : ''}`;
      if (list) url += `&list=${encodeURIComponent(list)}${index != null ? `&index=${index + 1}` : ''}`;
      if (root && !root.hidden) {
        YF.ui.closePop();
        YF.ui.closeModal();
        YF.ui.stopPreviews();
        root.classList.add('yf-leaving');
        clearTimeout(leaveTimer);
        leaveTimer = setTimeout(() => root && root.classList.remove('yf-leaving'), 7000);
      }
      YF.log('play', v.id, source);
      YF.api.navigate(url).catch(() => location.assign(url));
    },
    openInfo(v) { YF.ui.infoModal(v); },
    toggleList(v) {
      const on = YF.store.toggleMyList(v);
      app.invalidate();
      YF.ui.toast(on ? 'Added to My List' : 'Removed from My List');
      return on;
    },
    // Thumbs down / up / love. Saved locally for recommendations and mirrored to
    // your YouTube account (like, dislike or neither), so Liked videos stays in sync.
    ratedThisSession: new Set(),
    rate(v, value, { toast = YF.ui.toast } = {}) {
      const next = YF.store.feedbackOf(v.id) === value ? 0 : value;
      YF.actions.ratedThisSession.add(v.id);
      YF.store.setFeedback(v, next);
      app.invalidate();
      if (next < 0) {
        YF.ui.closePop();
        removeTiles(`.yf-tile[data-id="${CSS.escape(v.id)}"]`);
        toast('Got it. You\'ll see fewer videos like this.');
      } else if (next === 2) {
        toast('Loved it! Added to your likes. More like this up front.');
      } else if (next > 0) {
        toast('Liked. Youflix will find more like this.');
      } else {
        toast('Rating removed');
      }
      const status = next > 0 ? 'like' : next < 0 ? 'dislike' : 'none';
      YF.api.rate(v.id, status).then(() => YF.store.cacheDel('liked', 'core')).catch((e) => {
        const msg = String((e && e.message) || e);
        if (/signed out/.test(msg)) toast('Saved in Youflix. Sign in to YouTube to save it to your likes too.');
        else toast('Saved in Youflix, but YouTube didn\'t take the like. Try again in a moment.');
      });
      return next;
    },
    markWatched(v, el) {
      YF.store.markWatched(v);
      app.invalidate();
      YF.ui.closePop();
      removeTiles(`.yf-tile[data-id="${CSS.escape(v.id)}"]`);
      if (el && el.isConnected) el.remove();
      YF.ui.toast('Marked as watched');
    },
    notInterested(v) {
      YF.store.dismiss(v.id);
      app.invalidate();
      YF.ui.closePop();
      removeTiles(`.yf-tile[data-id="${CSS.escape(v.id)}"]`);
      YF.ui.toast('Hidden. You won\'t see this video again.');
    },
    blockChannel(v) {
      const key = YF.engine.chKey(v);
      if (!key) return;
      YF.store.blockChannel(key, v.channel);
      app.invalidate();
      YF.ui.closePop();
      removeTiles(`.yf-tile[data-ch="${CSS.escape(key)}"]`);
      YF.ui.toast(`You won't be recommended ${v.channel || 'this channel'} anymore`);
    },
    removeFromContinue(v, el) {
      YF.store.hideFromContinue(v.id);
      YF.ui.closePop();
      const rowEl = el && el.closest('.yf-row');
      if (el) el.remove();
      if (rowEl && !rowEl.querySelector('.yf-tile')) rowEl.remove();
      YF.ui.relayout();
      YF.ui.toast('Removed from Continue Watching');
    },
    openChannel(id, name) {
      if (!id) return;
      if (root && !root.hidden) show('channel', { id, name });
      else YF.actions.openNative(`/channel/${id}`);
    },
    openNative(path) { YF.api.navigate(path).catch(() => location.assign(path)); },
    goHome() { YF.api.navigate('/').catch(() => location.assign('/')); },
    async refresh() {
      await YF.store.cacheClear();
      app.core = null;
      app.profile = null;
      if (root) show(tab === 'search' || !tab ? prevTab : tab, tabArg);
      YF.ui.toast('Fresh recommendations coming up');
    },
    classic() { YF.store.setSetting('enabled', false); },
  };

  // ---------------- boot ----------------
  async function init() {
    await YF.store.load();
    if (document.readyState === 'loading') {
      await new Promise((r) => document.addEventListener('DOMContentLoaded', r, { once: true }));
    }
    YF.store.onChange((keys) => {
      if (keys.includes('settings')) { route(); YF.watch.refresh(); }
      if (keys.some((k) => k === 'feedback' || k === 'blocked' || k === 'mylist' || k === 'dismissed')) app.invalidate();
    });
    window.addEventListener('yt-navigate-finish', onMaybeNavigated);
    window.addEventListener('popstate', onMaybeNavigated);
    window.addEventListener('resize', U.debounce(() => YF.ui.relayout(), 150));
    document.addEventListener('keydown', (e) => {
      if (!root || root.hidden) return;
      const t = e.target;
      const typing = t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
      if (e.key === '/' && !typing && !YF.ui.modalOpen) { e.preventDefault(); e.stopPropagation(); app.focusSearch(); }
    }, true);
    setInterval(maintain, 500);
    lastHref = location.href;
    route();
    setTimeout(() => YF.profiles.remember(), 4000);
  }

  init().catch((e) => console.error('[youflix] init failed', e));
})();

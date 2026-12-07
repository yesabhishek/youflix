// Profiles: Netflix-style "Who's watching?" over YouTube's own account switcher.
// A profile is anything YouTube lets you switch to: your channels (brand
// accounts) and every Google account signed in to this browser. Switching goes
// through YouTube's own sign-in URL for that account, exactly as its menu does.
(() => {
  const YF = window.YF;
  const U = YF.util;
  const { h, icon } = U;

  const BACK_TO_YT = 'https://www.youtube.com/signin?action_handle_signin=true&app=desktop&next=%2F';
  const SIGN_IN = `https://accounts.google.com/ServiceLogin?service=youtube&passive=true&continue=${encodeURIComponent(BACK_TO_YT)}`;
  const ADD_ACCOUNT = `https://accounts.google.com/AddSession?service=youtube&continue=${encodeURIComponent(BACK_TO_YT)}`;

  let listP = null;
  let listAt = 0;
  function list() {
    if (!listP || Date.now() - listAt > 5 * 60e3) {
      listAt = Date.now();
      listP = YF.api.accounts().catch((e) => { listP = null; throw e; });
      listP.then((accts) => YF.store.nameProfile(accts.find((a) => a.selected))).catch(() => {});
    }
    return listP;
  }

  // Put a name to this profile once a day, for the toolbar popup.
  async function remember() {
    const p = YF.store.profile();
    if (!p.signedIn) { YF.store.nameProfile(null).catch(() => {}); return; }
    try {
      const k = `youflix:named:${p.pid}`;
      if (Date.now() - Number(localStorage.getItem(k) || 0) < 864e5) return;
      localStorage.setItem(k, String(Date.now()));
    } catch { return; }
    list().catch(() => {});
  }

  // Only ever follow links back to YouTube or to Google's own account pages.
  function safeUrl(u) {
    if (!u) return null;
    try {
      const x = new URL(u, location.origin);
      if (x.origin === location.origin || x.origin === 'https://accounts.google.com') return x.href;
    } catch {}
    return null;
  }

  function switchUrl(a) {
    return safeUrl(a.signinUrl)
      || (a.pageId ? safeUrl(`/signin?action_handle_signin=true&pageid=${encodeURIComponent(a.pageId)}&next=%2F&skip_identity_prompt=true`) : null);
  }

  // Each profile keeps its own taste, progress and feed cache (see store.js), so
  // switching is just YouTube's own account switch and a reload.
  function go(url) {
    location.assign(url);
  }

  async function switchTo(a) {
    if (a.selected) { close(); return; }
    const url = switchUrl(a);
    if (!url) { YF.ui.toast('YouTube didn\'t offer a way to switch to that profile'); return; }
    if (picker.el) picker.el.classList.add('leaving');
    go(url);
  }

  function initial(name) {
    return (String(name || '?').trim()[0] || '?').toUpperCase();
  }

  // Stable colour per name for profiles without a photo.
  function hue(name) {
    let x = 0;
    for (const c of String(name || '')) x = (x * 31 + c.charCodeAt(0)) >>> 0;
    return x % 360;
  }

  function face(a, cls) {
    if (a.photo) return h('img', { class: cls, src: a.photo, alt: '', referrerpolicy: 'no-referrer' });
    return h('span', { class: `${cls} yf-face-ph`, style: { '--h': String(hue(a.name)) } }, initial(a.name));
  }

  // ---------------- full-screen picker ----------------
  function close() {
    if (!picker.el) return;
    picker.el.remove();
    picker.el = null;
    document.removeEventListener('keydown', onKey, true);
  }
  function onKey(e) { if (e.key === 'Escape') { e.stopPropagation(); close(); } }

  function profileTile(a) {
    return h('button', {
      class: `yf-who-tile${a.selected ? ' current' : ''}${a.disabled ? ' off' : ''}`,
      disabled: a.disabled || null,
      title: [a.name, a.handle, a.email].filter(Boolean).join(' · '),
      onclick: () => switchTo(a),
    },
    h('div', { class: 'yf-who-face' }, face(a, 'yf-who-img'), a.selected ? h('span', { class: 'yf-who-now' }, 'Watching') : null),
    h('div', { class: 'yf-who-name' }, a.name),
    h('div', { class: 'yf-who-sub' }, a.handle || a.email || ''));
  }

  function actionTile(label, ic, url) {
    return h('button', { class: 'yf-who-tile add', onclick: () => go(url) },
      h('div', { class: 'yf-who-face' }, h('span', { class: 'yf-who-img yf-who-plus' }, icon(ic))),
      h('div', { class: 'yf-who-name' }, label),
      h('div', { class: 'yf-who-sub' }, ''));
  }

  function picker() {
    const root = YF.app.root;
    if (!root) return;
    YF.ui.closePop();
    YF.ui.closeModal();
    close();
    const grid = h('div', { class: 'yf-who-grid' },
      Array.from({ length: 3 }, () => h('div', { class: 'yf-who-tile' }, h('div', { class: 'yf-who-face' }, h('div', { class: 'yf-who-img yf-skel' })))));
    const note = h('p', { class: 'yf-who-note' }, 'Profiles are your YouTube channels and the Google accounts signed in to this browser.');
    const el = h('div', { class: 'yf-who', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Who\'s watching?' },
      h('div', { class: 'yf-who-top' }, U.logo(), h('button', { class: 'yf-who-close', 'aria-label': 'Close', title: 'Close (Esc)', onclick: close }, icon('close'))),
      h('div', { class: 'yf-who-inner' }, h('h1', { class: 'yf-who-title' }, 'Who\'s watching?'), grid, note));
    root.append(el);
    picker.el = el;
    document.addEventListener('keydown', onKey, true);

    list().then((accts) => {
      if (!el.isConnected) return;
      if (!accts.length) throw new Error('none');
      // Current profile first, then the rest as YouTube orders them.
      const sorted = accts.slice().sort((a, b) => (b.selected ? 1 : 0) - (a.selected ? 1 : 0));
      grid.replaceChildren(...sorted.map(profileTile), actionTile('Add account', 'add', ADD_ACCOUNT));
      const first = grid.querySelector('.yf-who-tile:not(.current)') || grid.querySelector('.yf-who-tile');
      if (first) first.focus({ preventScroll: true });
    }).catch(() => {
      if (!el.isConnected) return;
      grid.replaceChildren(actionTile('Sign in', 'people', SIGN_IN), actionTile('Add account', 'add', ADD_ACCOUNT));
      note.textContent = 'Sign in to YouTube to see your profiles here. Every Google account you add to this browser shows up as a profile.';
    });
  }
  picker.el = null;

  // ---------------- profile menu (nav dropdown) ----------------
  let menuFilled = false;
  function menuSection(host) {
    if (menuFilled && host.childElementCount) return;
    menuFilled = true;
    list().then((accts) => {
      if (!accts.length) return;
      const sorted = accts.slice().sort((a, b) => (b.selected ? 1 : 0) - (a.selected ? 1 : 0)).slice(0, 6);
      host.replaceChildren(...sorted.map((a) => h('button', {
        class: `yf-menu-acct${a.selected ? ' on' : ''}`, title: [a.handle, a.email].filter(Boolean).join(' · '), onclick: () => switchTo(a),
      }, face(a, 'yf-menu-face'), h('span', { class: 'yf-menu-acct-name' }, a.name), a.selected ? icon('check', 'yf-menu-check') : null)),
      h('hr'));
    }).catch(() => { menuFilled = false; });
  }

  YF.profiles = { list, picker, menuSection, close, remember };
})();

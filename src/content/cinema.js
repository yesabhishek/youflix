// Cinema: a Netflix-style full-window player for /watch pages.
//
// YouTube's own player keeps doing the playback (ads, captions, quality,
// history all keep working); we stretch it to the window, hide its chrome,
// and draw our own controls on top. Commands go through the MAIN-world bridge
// (player API); state is read straight from the <video> element.
(() => {
  const YF = window.YF;
  const U = YF.util;
  const { h, icon } = U;
  const html = document.documentElement;

  // YouTube's own API stops at 2x; above that we set the <video> rate directly.
  // Browsers cap <video> playback at 16x.
  const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5, 6, 8, 10, 12, 16];
  const MAX_RATE = 16;
  const API_MAX_RATE = 2;
  const HOLD_AFTER = 450;      // ms press before "hold for 2x" kicks in
  // Trackpad pinch arrives as ctrl+wheel; Chromium uses deltaY = -100 * ln(scale),
  // so ~18 units is a ~20% spread or squeeze per speed step.
  const PINCH_STEP = 18;
  const PINCH_COOLDOWN = 120;  // ms between steps within one pinch
  const HIDE_AFTER = 3000;
  const PAUSE_INFO_AFTER = 5000;
  const UP_NEXT_AT = 15;

  let root = null;
  let E = {};
  let active = false;
  let tickTimer = null;
  let hideTimer = null;
  let clickTimer = null;
  let pausedSince = 0;
  let vid = null;
  let meta = null;
  let sb = null;
  let picks = null;
  let queue = null; // songs queued from the Music tab, when this video is one of them
  let audioFor = null; // video id the listening screen was last drawn for
  let audioManual = false; // listening mode asked for on a non-music video (until you leave the player)
  let upNextCancelled = false;
  let navigatingNext = false;
  let scrub = null; // { t } while dragging the progress bar
  let forcedRate = null; // a rate above 2x that we keep re-applying
  let forceResets = []; // times YouTube knocked that rate back (to detect it can't keep up)
  let hold = null; // { prev } while press-and-hold is speeding things up
  let holdTimer = null;
  let suppressClick = false;
  let hudTimer = null;
  const suspended = new Set(); // videos where you chose "Details & comments"

  const player = () => document.getElementById('movie_player');
  const video = () => document.querySelector('#movie_player video.html5-main-video') || document.querySelector('#movie_player video');
  const cmd = (fn, ...args) => YF.api.bridge('player', { fn, args }, 3000).catch(() => null);
  const urlParam = (k) => { try { return new URL(location.href).searchParams.get(k); } catch { return null; } };
  const enabledSetting = () => YF.store.settings().cinema !== false;
  // Trust YouTube's own flag; a loading or errored player also has no duration.
  const isLive = (v) => (meta ? !!meta.isLive : !!(v && v.duration === Infinity));
  const adShowing = () => !!(player() && player().classList.contains('ad-showing'));

  function nudgeLayout() {
    [0, 120, 400, 1000].forEach((ms) => setTimeout(() => {
      window.dispatchEvent(new Event('resize'));
      YF.api.bridge('resize', {}, 1500).catch(() => {});
    }, ms));
  }

  // ---------------- storyboard (scrub previews) ----------------
  function parseStoryboard(spec) {
    if (!spec) return null;
    const parts = spec.split('|');
    const base = parts[0];
    const levels = parts.slice(1).map((s, i) => {
      const [w, hgt, count, cols, rows, interval, name, sigh] = s.split('#');
      return { i, w: +w, h: +hgt, count: +count, cols: +cols, rows: +rows, interval: +interval, name, sigh };
    }).filter((l) => l.count > 0 && l.cols > 0 && l.rows > 0);
    if (!levels.length) return null;
    const L = levels[levels.length - 1];
    return {
      ...L,
      frame(t, dur) {
        let idx = L.interval > 0 ? Math.floor((t * 1000) / L.interval) : Math.floor((t / Math.max(1, dur)) * L.count);
        idx = U.clamp(idx, 0, L.count - 1);
        const per = L.cols * L.rows;
        const sheet = Math.floor(idx / per);
        const k = idx % per;
        const url = base.replace('$L', String(L.i)).replace('$N', (L.name || 'default').replace('$M', String(sheet)))
          + (L.sigh ? `&sigh=${encodeURIComponent(L.sigh)}` : '');
        return { url, x: (k % L.cols) * L.w, y: Math.floor(k / L.cols) * L.h };
      },
    };
  }

  // ---------------- DOM ----------------
  function btn(cls, title, child, onclick) {
    return h('button', {
      class: `yfc-btn ${cls}`, title, 'aria-label': title,
      onclick: (e) => { e.stopPropagation(); if (e.detail) e.currentTarget.blur(); onclick(e); },
    }, child);
  }

  function build() {
    E = {};
    E.hit = h('div', { class: 'yfc-hit' });
    E.hit.addEventListener('click', () => {
      if (suppressClick) { suppressClick = false; return; } // that was a hold, not a click
      clearTimeout(clickTimer);
      clickTimer = setTimeout(togglePlay, 220);
    });
    E.hit.addEventListener('dblclick', () => { clearTimeout(clickTimer); if (!hold) toggleFullscreen(); });
    E.hit.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      suppressClick = false;
      clearTimeout(holdTimer);
      holdTimer = setTimeout(startHold, HOLD_AFTER);
    });
    const endPress = () => { clearTimeout(holdTimer); if (hold) endHold(); };
    E.hit.addEventListener('pointerup', endPress);
    E.hit.addEventListener('pointercancel', endPress);
    E.hit.addEventListener('pointerleave', endPress);
    E.hit.addEventListener('contextmenu', () => { clearTimeout(holdTimer); if (hold) endHold(); });

    E.top = h('div', { class: 'yfc-top' },
      btn('yfc-back', 'Back to Youflix', [icon('back'), h('span', { class: 'yfc-back-label' }, 'Back to Browse')], () => YF.actions.goHome()),
      h('span', { class: 'yfc-spacer' }),
      E.queueLabel = h('button', { class: 'yfc-queue-label', hidden: true, onclick: (e) => { e.stopPropagation(); togglePanel(); } }),
      E.audioToggle = btn('yfc-chip yfc-audio-toggle', 'Switch between listening (audio only) and watching', '', toggleAudio),
      E.live = h('span', { class: 'yfc-live', hidden: true }, 'LIVE'),
      btn('yfc-chip', 'Show description and comments', [icon('info'), 'Details & comments'], suspend));

    E.flash = h('div', { class: 'yfc-flash' });

    // "Rate this": shown whenever the video is paused or has finished.
    E.rateSlot = h('div', { class: 'yfc-rate-slot' });
    E.rateStrip = h('div', { class: 'yfc-rate-strip' }, h('div', { class: 'yfc-rate-label' }, 'Rate this'), E.rateSlot);
    E.rateStrip.addEventListener('click', (e) => e.stopPropagation());

    E.pInfo = h('div', { class: 'yfc-pinfo' },
      h('div', { class: 'yfc-pinfo-kicker' }, 'You\'re watching'),
      E.pTitle = h('h1', { class: 'yfc-pinfo-title' }),
      E.pChannel = h('div', { class: 'yfc-pinfo-channel', hidden: true }),
      E.pMeta = h('div', { class: 'yfc-pinfo-meta' }),
      E.pDesc = h('p', { class: 'yfc-pinfo-desc' }));

    // progress
    E.buf = h('i', { class: 'yfc-buf' });
    E.played = h('i', { class: 'yfc-played' });
    E.knob = h('i', { class: 'yfc-knob' });
    E.sbImg = h('div', { class: 'yfc-sb' });
    E.tipTime = h('div', { class: 'yfc-tip-time' });
    E.tip = h('div', { class: 'yfc-tip' }, E.sbImg, E.tipTime);
    E.track = h('div', { class: 'yfc-track' }, E.buf, E.played, E.knob);
    E.bar = h('div', { class: 'yfc-bar', role: 'slider', 'aria-label': 'Seek' }, E.track, E.tip);
    E.remaining = h('div', { class: 'yfc-remaining' });
    wireBar();

    // volume
    E.volFill = h('i', { class: 'yfc-vol-fill' });
    E.volKnob = h('i', { class: 'yfc-vol-knob' });
    E.volTrack = h('div', { class: 'yfc-vol-track' }, E.volFill, E.volKnob);
    E.volPop = h('div', { class: 'yfc-vol-pop' }, E.volTrack);
    E.volBtn = btn('yfc-vol-btn', 'Mute (M)', icon('vol'), toggleMute);
    wireVolume();

    // speed
    E.speedMenu = h('div', { class: 'yfc-menu yfc-speed-menu', role: 'menu' },
      h('div', { class: 'yfc-menu-title' }, 'Playback speed'),
      E.speedOpts = h('div', { class: 'yfc-speed-opts' }, SPEEDS.map((r) => h('button', {
        class: 'yfc-speed-opt', dataset: { rate: String(r) },
        onclick: (e) => { e.stopPropagation(); setRate(r); showHud(); closeMenus(); },
      }, h('i'), h('span', null, `${fmtRate(r)}×`)))),
      h('div', { class: 'yfc-menu-hint' }, 'Pinch out on the trackpad to speed up, in to slow down. Or press < >. Press and hold the video to double the speed.'));
    E.speedBadge = h('span', { class: 'yfc-speed-badge', hidden: true });
    E.qualityOpts = h('div', { class: 'yfc-q-opts' });
    E.qualityMenu = h('div', { class: 'yfc-menu yfc-quality-menu', role: 'menu' }, h('div', { class: 'yfc-menu-title' }, 'Video quality'), E.qualityOpts);

    // speed HUD
    E.hudIcon = h('div', { class: 'yfc-hud-ic' });
    E.hudVal = h('div', { class: 'yfc-hud-val' });
    E.hudScale = h('div', { class: 'yfc-hud-scale' }, SPEEDS.map((r, i) => h('i', {
      class: r === 1 ? 'one' : null, style: { height: `${6 + Math.round(i * 1.4)}px` },
    })));
    E.hudHint = h('div', { class: 'yfc-hud-hint' });
    E.hud = h('div', { class: 'yfc-hud', role: 'status', 'aria-live': 'polite' },
      E.hudIcon, E.hudVal, h('div', { class: 'yfc-hud-right' }, E.hudScale, E.hudHint));

    E.title = h('div', { class: 'yfc-title' });
    E.play = btn('yfc-play', 'Play (Space)', icon('play'), togglePlay);
    E.next = btn('yfc-next', 'Next video (Shift+N)', icon('next'), playNext);
    E.cc = btn('yfc-cc', 'Subtitles (C)', icon('cc'), toggleCaptions);
    E.fs = btn('yfc-fs', 'Full screen (F)', icon('fs'), toggleFullscreen);

    E.ctrls = h('div', { class: 'yfc-ctrls' },
      h('div', { class: 'yfc-group' },
        E.play,
        E.back10 = btn('yfc-seek', 'Back 10 seconds (←)', U.seekIcon(-1), () => seekBy(-10)),
        E.fwd10 = btn('yfc-seek', 'Forward 10 seconds (→)', U.seekIcon(1), () => seekBy(10)),
        h('div', { class: 'yfc-vol' }, E.volBtn, E.volPop)),
      E.title,
      h('div', { class: 'yfc-group' },
        E.next,
        E.rateBtnSlot = h('div', { class: 'yfc-rate-ctl' }),
        E.listBtn = btn('yfc-list', 'More Like This', icon('episodes'), togglePanel),
        E.cc,
        h('div', { class: 'yfc-speed yfc-quality' }, E.qualityBtn = btn('yfc-quality-btn', 'Video quality', h('span', { class: 'yfc-q-label' }, 'Auto'), toggleQualityMenu), E.qualityMenu),
        h('div', { class: 'yfc-speed' }, btn('yfc-speed-btn', 'Playback speed (pinch, or < >)', icon('speed'), toggleSpeedMenu), E.speedBadge, E.speedMenu),
        E.fs));

    E.bottom = h('div', { class: 'yfc-bottom' },
      h('div', { class: 'yfc-bar-row' }, E.bar, E.remaining),
      E.ctrls);

    // up next
    E.unImg = h('img', { alt: '' });
    E.unTitle = h('div', { class: 'yfc-un-title' });
    E.unCount = h('span', { class: 'yfc-un-count' });
    E.unFill = h('i');
    E.upNext = h('div', { class: 'yfc-upnext', hidden: true },
      h('div', { class: 'yfc-un-thumb', onclick: (e) => { e.stopPropagation(); playNext(); } }, E.unImg, h('div', { class: 'yfc-un-play' }, icon('play')), h('div', { class: 'yfc-un-bar' }, E.unFill)),
      h('div', { class: 'yfc-un-body' },
        h('div', { class: 'yfc-un-label' }, 'Up next ', E.unCount),
        E.unTitle,
        h('div', { class: 'yfc-un-actions' },
          btn('yfc-un-go', 'Play next video', [icon('play'), 'Play now'], playNext),
          btn('yfc-un-cancel', 'Keep watching', 'Cancel', cancelUpNext))));

    // More Like This drawer
    E.panelList = h('div', { class: 'yfc-panel-list' });
    E.panel = h('aside', { class: 'yfc-panel', 'aria-label': 'More Like This' },
      h('div', { class: 'yfc-panel-head' },
        E.panelTitle = h('h2', null, 'More Like This'),
        btn('yfc-panel-close', 'Close', icon('close'), togglePanel)),
      E.panelList);

    // Listening screen for music: cover art instead of the video.
    E.aBg = h('div', { class: 'yfc-audio-bg' });
    E.aArt = h('div', { class: 'yfc-audio-art' });
    E.aTitle = h('h1', { class: 'yfc-audio-title' });
    E.aArtist = h('div', { class: 'yfc-audio-artist' });
    E.aFrom = h('div', { class: 'yfc-audio-from' });
    E.audio = h('div', { class: 'yfc-audio-pane', 'aria-hidden': 'true' }, E.aBg,
      h('div', { class: 'yfc-audio-card' }, E.aArt,
        h('div', { class: 'yfc-audio-text' }, h('div', { class: 'yfc-audio-kicker' }, h('span', { class: 'yfc-eq' }, h('i'), h('i'), h('i')), 'Now playing'), E.aTitle, E.aArtist, E.aFrom)));

    root = h('div', { id: 'yf-cinema', class: 'show' },
      E.audio, E.hit, h('div', { class: 'yfc-shade-top' }), h('div', { class: 'yfc-shade-bottom' }), h('div', { class: 'yfc-shade-paused' }),
      E.pInfo, E.flash, E.hud, E.top, E.rateStrip, E.upNext, E.bottom, E.panel);

    root.addEventListener('mousemove', () => wake());
    root.addEventListener('wheel', onWheel, { passive: false });
    root.addEventListener('mouseleave', () => { if (!scrub) scheduleHide(600); });
    E.panel.addEventListener('mousemove', (e) => e.stopPropagation());
    E.panel.addEventListener('click', (e) => e.stopPropagation());
    document.body.append(root);
  }

  function wireBar() {
    const timeAt = (clientX) => {
      const r = E.track.getBoundingClientRect();
      const v = video();
      const dur = v && Number.isFinite(v.duration) ? v.duration : 0;
      return { t: U.clamp((clientX - r.left) / r.width, 0, 1) * dur, x: U.clamp(clientX - r.left, 0, r.width), w: r.width, dur };
    };
    const showTip = (p) => {
      E.tip.style.left = `${U.clamp(p.x, 96, p.w - 96)}px`;
      E.tipTime.textContent = U.fmtClock(p.t);
      if (sb) {
        const f = sb.frame(p.t, p.dur);
        E.sbImg.hidden = false;
        E.sbImg.style.width = `${sb.w}px`;
        E.sbImg.style.height = `${sb.h}px`;
        E.sbImg.style.backgroundImage = `url("${f.url}")`;
        E.sbImg.style.backgroundPosition = `-${f.x}px -${f.y}px`;
      } else {
        E.sbImg.hidden = true;
      }
    };
    E.bar.addEventListener('pointermove', (e) => {
      const p = timeAt(e.clientX);
      showTip(p);
      E.bar.classList.add('hover');
      if (scrub) { scrub.t = p.t; paintProgress(p.t, p.dur); }
    });
    E.bar.addEventListener('pointerleave', () => { if (!scrub) E.bar.classList.remove('hover'); });
    E.bar.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      E.bar.setPointerCapture(e.pointerId);
      const p = timeAt(e.clientX);
      scrub = { t: p.t };
      E.bar.classList.add('hover', 'scrubbing');
      paintProgress(p.t, p.dur);
      showTip(p);
    });
    const end = () => {
      if (!scrub) return;
      cmd('seekTo', scrub.t, true);
      scrub = null;
      E.bar.classList.remove('scrubbing', 'hover');
      wake();
    };
    E.bar.addEventListener('pointerup', end);
    E.bar.addEventListener('pointercancel', end);
    E.bar.addEventListener('click', (e) => e.stopPropagation());
  }

  function wireVolume() {
    let drag = false;
    const setFrom = (clientY) => {
      const r = E.volTrack.getBoundingClientRect();
      const pct = Math.round(U.clamp((r.bottom - clientY) / r.height, 0, 1) * 100);
      cmd('setVolume', pct);
      if (pct > 0) cmd('unMute');
      paintVolume(pct / 100, pct === 0);
    };
    E.volTrack.addEventListener('pointerdown', (e) => { e.stopPropagation(); drag = true; E.volTrack.setPointerCapture(e.pointerId); setFrom(e.clientY); });
    E.volTrack.addEventListener('pointermove', (e) => { if (drag) setFrom(e.clientY); });
    E.volTrack.addEventListener('pointerup', () => { drag = false; });
    E.volPop.addEventListener('click', (e) => e.stopPropagation());
  }

  // ---------------- speed ----------------
  const fmtRate = (r) => String(+Number(r).toFixed(2));

  function setRate(r) {
    const v = video();
    if (!v) return;
    if (r > API_MAX_RATE) {
      forcedRate = r;
      cmd('setPlaybackRate', API_MAX_RATE); // keep YouTube's own state as close as it allows
      v.playbackRate = r;
    } else {
      forcedRate = null;
      cmd('setPlaybackRate', r);
      v.playbackRate = r; // instant feedback; the API call settles the same value
    }
    paintSpeed(r);
  }

  function canChangeSpeed(v) {
    if (!v) return false;
    if (adShowing()) return false;
    if (isLive(v) && !(meta && meta.lengthSeconds)) { toastHere('Speed is fixed for live streams'); return false; }
    return true;
  }

  function stepRate(dir) {
    const v = video();
    if (!canChangeSpeed(v) || hold) return;
    const cur = v.playbackRate;
    const next = dir > 0 ? SPEEDS.find((s) => s > cur + 0.01) : [...SPEEDS].reverse().find((s) => s < cur - 0.01);
    if (next == null) { showHud({ limit: true }); return; }
    setRate(next);
    showHud();
  }

  function startHold() {
    const v = video();
    if (!v || v.paused || hold || !canChangeSpeed(v)) return;
    const prev = forcedRate || v.playbackRate;
    hold = { prev };
    suppressClick = true;
    clearTimeout(clickTimer);
    setRate(prev >= 2 ? Math.min(MAX_RATE, prev * 2) : 2);
    showHud({ hold: true });
  }

  function endHold() {
    const { prev } = hold;
    hold = null;
    setRate(prev);
    showHud({ restored: true });
  }

  // Pinch out (spread) = faster, pinch in (squeeze) = slower. Plain scrolling is
  // left alone so the More Like This drawer still scrolls.
  let pinchAcc = 0;
  let pinchLast = 0;
  let stepLast = 0;
  function onWheel(e) {
    if (!active || !e.ctrlKey) return;
    e.preventDefault(); // no page zoom inside the player
    const now = performance.now();
    if (now - pinchLast > 320) pinchAcc = 0; // a new pinch
    pinchLast = now;
    pinchAcc += -e.deltaY; // spread => deltaY < 0
    if (Math.abs(pinchAcc) >= PINCH_STEP && now - stepLast > PINCH_COOLDOWN) {
      const dir = Math.sign(pinchAcc);
      pinchAcc = 0;
      stepLast = now;
      stepRate(dir);
    }
  }

  function showHud({ hold: holding, limit, restored } = {}) {
    if (!E.hud) return;
    const v = video();
    const r = v ? v.playbackRate : 1;
    E.hud.classList.toggle('hold', !!holding);
    E.hudIcon.replaceChildren(icon(holding ? 'forward2' : 'speed'));
    E.hudVal.replaceChildren(fmtRate(r), h('small', null, '×'));
    const idx = SPEEDS.reduce((best, s, i) => (Math.abs(s - r) < Math.abs(SPEEDS[best] - r) ? i : best), 0);
    [...E.hudScale.children].forEach((b, i) => {
      b.classList.toggle('fill', i < idx);
      b.classList.toggle('cur', i === idx);
    });
    E.hudHint.textContent = holding ? 'Release to go back'
      : limit ? (r >= SPEEDS[SPEEDS.length - 1] ? 'That\'s the fastest' : 'That\'s the slowest')
        : restored ? 'Back to your speed'
          : r > 8 ? 'Very fast: may stutter, sound may cut out'
            : r > 4 ? 'Sound may cut out above 4×' : 'Pinch out faster · in slower';
    E.hud.classList.remove('limit');
    if (limit) { void E.hud.offsetWidth; E.hud.classList.add('limit'); }
    E.hud.classList.add('on');
    clearTimeout(hudTimer);
    if (!holding) hudTimer = setTimeout(() => E.hud.classList.remove('on'), restored ? 900 : 1400);
  }

  function paintSpeed(r) {
    if (!E.speedBadge) return;
    const off = Math.abs(r - 1) > 0.01;
    E.speedBadge.hidden = !off;
    if (off) E.speedBadge.textContent = `${fmtRate(r)}×`;
    [...E.speedOpts.children].forEach((o) => o.classList.toggle('on', Math.abs(Number(o.dataset.rate) - r) < 0.01));
  }

  // ---------------- actions ----------------
  function flash(child) {
    E.flash.replaceChildren(h('div', { class: 'yfc-flash-ic' }, child));
    E.flash.classList.remove('go');
    void E.flash.offsetWidth; // restart the animation
    E.flash.classList.add('go');
  }

  function togglePlay() {
    const v = video();
    if (!v) return;
    if (v.paused || v.ended) { cmd('playVideo'); flash(icon('play')); }
    else { cmd('pauseVideo'); flash(icon('pause')); }
    wake();
  }

  function seekBy(d) {
    const v = video();
    if (!v || isLive(v)) return;
    const t = U.clamp(v.currentTime + d, 0, Math.max(0, v.duration - 0.5));
    cmd('seekTo', t, true);
    flash(U.seekIcon(d));
    wake();
  }

  function volumeBy(d) {
    const v = video();
    if (!v) return;
    const pct = Math.round(U.clamp((v.muted ? 0 : v.volume) + d, 0, 1) * 100);
    cmd('setVolume', pct);
    if (pct > 0) cmd('unMute');
    paintVolume(pct / 100, pct === 0);
    flash(icon(pct === 0 ? 'mute' : pct < 50 ? 'volLow' : 'vol'));
  }

  function toggleMute() {
    const v = video();
    if (!v) return;
    if (v.muted || v.volume === 0) { cmd('unMute'); if (v.volume === 0) cmd('setVolume', 50); flash(icon('vol')); }
    else { cmd('mute'); flash(icon('mute')); }
  }

  const ccButton = () => document.querySelector('#movie_player .ytp-subtitles-button');
  function toggleCaptions() {
    const b = ccButton();
    if (!b || b.style.display === 'none') { toastHere('No subtitles for this video'); return; }
    b.click();
    setTimeout(paint, 60);
  }

  function toggleFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else html.requestFullscreen({ navigationUI: 'hide' }).catch(() => {});
  }

  function toggleSpeedMenu() {
    const open = !E.speedMenu.classList.contains('open');
    closeMenus();
    E.speedMenu.classList.toggle('open', open);
  }
  function closeMenus() {
    if (E.speedMenu) E.speedMenu.classList.remove('open');
    if (E.qualityMenu) E.qualityMenu.classList.remove('open');
  }

  // ---------------- quality ----------------
  const Q_LABELS = { hd2160: '4K', hd1440: '1440p', hd1080: '1080p', hd720: '720p', large: '480p', medium: '360p', small: '240p', tiny: '144p', auto: 'Auto' };
  const Q_ORDER = ['hd2160', 'hd1440', 'hd1080', 'hd720', 'large', 'medium', 'small', 'tiny'];
  const qualityPref = () => YF.store.settings().quality || 'auto';
  const menuOpen = () => (E.speedMenu && E.speedMenu.classList.contains('open')) || (E.qualityMenu && E.qualityMenu.classList.contains('open'));

  async function setQuality(q) {
    await cmd('setPlaybackQualityRange', q, q);
    paintQualityLabel(q);
  }
  function paintQualityLabel(q) {
    if (!E.qualityBtn) return;
    const label = Q_LABELS[q] || 'Auto';
    E.qualityBtn.replaceChildren(h('span', { class: `yfc-q-label${/^hd/.test(q) ? ' hd' : ''}` }, label));
  }
  // Pick the preferred quality, or the best one below it that this video has.
  async function applyQuality() {
    if (root && root.classList.contains('audio')) { setQuality('tiny'); return; } // listening: save data
    const pref = qualityPref();
    if (pref === 'auto') { setQuality('auto'); return; }
    const levels = (await cmd('getAvailableQualityLevels')) || [];
    const ok = Q_ORDER.slice(Q_ORDER.indexOf(pref)).find((q) => levels.includes(q));
    setQuality(ok || 'auto');
  }
  async function toggleQualityMenu() {
    const open = !E.qualityMenu.classList.contains('open');
    closeMenus();
    if (!open) return;
    const [levels, cur] = await Promise.all([cmd('getAvailableQualityLevels'), cmd('getPlaybackQuality')]);
    const list = ['auto', ...Q_ORDER.filter((q) => (levels || []).includes(q))];
    const pref = qualityPref();
    E.qualityOpts.replaceChildren(...list.map((q) => h('button', {
      class: `yfc-speed-opt${q === pref ? ' on' : ''}`,
      onclick: (e) => {
        e.stopPropagation();
        YF.store.setSetting('quality', q);
        setQuality(q);
        closeMenus();
        toastHere(q === 'auto' ? 'Quality: Auto' : `Quality: ${Q_LABELS[q]}`);
      },
    }, h('i'), h('span', null, q === 'auto' ? `Auto${cur && cur !== 'unknown' && Q_LABELS[cur] ? ` (${Q_LABELS[cur]})` : ''}` : Q_LABELS[q]),
    /^hd/.test(q) ? h('em', { class: 'yfc-hd' }, q === 'hd2160' ? '4K' : 'HD') : null)));
    E.qualityMenu.classList.add('open');
  }

  function togglePanel() {
    const open = !root.classList.contains('panel-open');
    root.classList.toggle('panel-open', open);
    if (open) renderPanel();
    wake();
  }

  function nextItem() {
    if (!picks || !picks.length) return null;
    return picks.find((v) => v.id !== vid && !(YF.store.progressOf(v.id) && YF.store.progressOf(v.id).t / YF.store.progressOf(v.id).d > 0.9)) || picks[0];
  }

  function playNext() {
    if (urlParam('list')) { cmd('nextVideo'); return; }
    const n = nextItem();
    if (!n) return;
    navigatingNext = true;
    YF.actions.play(n, { source: 'cinema-next' });
  }

  function cancelUpNext() {
    upNextCancelled = true;
    E.upNext.hidden = true;
    // Also stop YouTube's own autoplay countdown, if it starts.
    const stopAutonav = () => document.querySelector('.ytp-autonav-endscreen-upnext-cancel-button')?.click();
    stopAutonav();
    setTimeout(stopAutonav, 1500);
  }

  function suspend() {
    if (vid) suspended.add(vid);
    leave();
    showReturnButton();
    toastHere('Showing details and comments. Use “Cinema” to go back.');
  }

  let returnBtn = null;
  function showReturnButton() {
    if (returnBtn && returnBtn.isConnected) return;
    returnBtn = h('button', { id: 'yf-cinema-return', title: 'Back to the cinema player', onclick: () => {
      if (vid) suspended.delete(vid);
      returnBtn.remove();
      window.scrollTo({ top: 0 });
      YF.cinema.enter();
    } }, icon('cinema'), 'Cinema');
    document.body.append(returnBtn);
  }
  function hideReturnButton() { if (returnBtn) returnBtn.remove(); returnBtn = null; }

  function toastHere(msg) {
    let t = document.getElementById('yf-cinema-toast');
    if (!t) { t = h('div', { id: 'yf-cinema-toast' }); document.body.append(t); }
    t.textContent = msg;
    t.classList.add('on');
    clearTimeout(t._h);
    t._h = setTimeout(() => t.classList.remove('on'), 2600);
  }

  // ---------------- rating ----------------
  // The video as the rest of Youflix sees it (for feedback and your likes).
  function currentVideo() {
    return {
      id: vid, title: (meta && meta.title) || '', channel: (meta && meta.author) || '', channelId: (meta && meta.channelId) || null,
      thumb: U.thumbFor(vid, 'hq720'), duration: (meta && meta.lengthSeconds) || null, views: (meta && meta.views) || null,
    };
  }

  function paintRating() {
    if (!E.rateSlot || !vid) return;
    const v = currentVideo();
    const repaint = () => { if (E.rateSlot._paint) E.rateSlot._paint(); if (E.rateBtnSlot._ctl) E.rateBtnSlot._ctl._paint(); };
    const say = (msg) => { toastHere(msg); repaint(); };
    const row = YF.ui.rateButtons(v, { toast: say });
    E.rateSlot.replaceChildren(row);
    E.rateSlot._paint = row._paint;
    const ctl = YF.ui.ratingControl(v, { cls: 'yfc-btn yfc-rate-btn', onRate: say });
    E.rateBtnSlot.replaceChildren(ctl);
    E.rateBtnSlot._ctl = ctl;
  }

  // If you already liked (or disliked) this on YouTube, show that.
  function syncRatingFromYouTube(id, status) {
    if (!status || id !== vid || YF.store.feedbackOf(id)) return;
    if (YF.actions.ratedThisSession && YF.actions.ratedThisSession.has(id)) return;
    const val = status === 'LIKE' ? 1 : status === 'DISLIKE' ? -1 : 0;
    if (!val) return;
    YF.store.setFeedback(currentVideo(), val);
    paintRating();
  }

  // ---------------- show / hide controls ----------------
  function wake() {
    if (!root) return;
    root.classList.add('show');
    root.classList.remove('pinfo');
    pausedSince = video() && video().paused ? Date.now() : 0;
    scheduleHide(HIDE_AFTER);
  }
  function scheduleHide(ms) {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      const v = video();
      if (!root || scrub || !v || v.paused || root.classList.contains('audio')) return;
      if (root.classList.contains('panel-open') || menuOpen()) return;
      if (E.bottom.matches(':hover') || E.top.matches(':hover')) { scheduleHide(1200); return; }
      root.classList.remove('show');
    }, ms);
  }

  // ---------------- painting ----------------
  function paintProgress(t, dur) {
    const pct = dur ? U.clamp(t / dur, 0, 1) * 100 : 0;
    E.played.style.width = `${pct}%`;
    E.knob.style.left = `${pct}%`;
  }

  function paintVolume(vol, muted) {
    const level = muted ? 0 : vol;
    E.volFill.style.height = `${level * 100}%`;
    E.volKnob.style.bottom = `${level * 100}%`;
    E.volBtn.replaceChildren(icon(level === 0 ? 'mute' : level < 0.5 ? 'volLow' : 'vol'));
  }

  function paintTitle() {
    if (!meta) return;
    E.title.replaceChildren(h('b', null, meta.author || ''), h('span', null, meta.title || ''));
    E.pTitle.textContent = meta.title || '';
    const bits = [meta.author];
    if (meta.views) bits.push(`${U.fmtCount(meta.views)} views`);
    if (meta.published) {
      const days = (Date.now() - Date.parse(meta.published)) / 864e5;
      if (Number.isFinite(days)) bits.push(U.fmtAge(days));
    }
    if (meta.lengthSeconds && !meta.isLive) bits.push(U.fmtLength(meta.lengthSeconds));
    E.pMeta.textContent = bits.filter(Boolean).slice(1).join('  ·  ');
    E.pChannel.hidden = !meta.author;
    E.pChannel.replaceChildren(...[
      meta.avatar ? h('img', { src: meta.avatar, alt: '', referrerpolicy: 'no-referrer' }) : h('span', { class: 'yfc-pinfo-initial' }, (meta.author || '?').slice(0, 1).toUpperCase()),
      h('div', { class: 'yfc-pinfo-chtext' }, h('b', null, meta.author || ''), meta.subs ? h('span', null, meta.subs) : null),
    ].filter(Boolean));
    const desc = (meta.description || '').split('\n')
      .map((s) => s.replace(/https?:\/\/\S+/g, '').replace(/\s+([:.,])/g, '$1').trim())
      .filter((s) => s && !/^#\w/.test(s) && !/^[^\p{L}]*$/u.test(s))
      .join(' ');
    E.pDesc.textContent = desc.length > 340 ? `${desc.slice(0, 340).replace(/\s+\S*$/, '')}…` : desc;
  }

  const audioPref = () => YF.store.settings().musicAudio !== false; // listening is the default for music
  const isMusicNow = () => !!(queue && queue.tracks.some((t) => t.id === vid));
  // Music from the Music tab follows your saved preference; any other video
  // can be switched to audio only by hand (it stays that way until you leave).
  const audioOn = () => (isMusicNow() ? audioPref() : audioManual);

  function toggleAudio() {
    if (isMusicNow()) YF.store.setSetting('musicAudio', !audioPref());
    else audioManual = !audioManual;
    paintAudio(true);
    applyQuality();
    toastHere(audioOn() ? 'Audio only: video hidden, uses less data' : 'Showing the video');
  }

  function paintAudio(force) {
    if (!root) return;
    const on = audioOn();
    root.classList.toggle('audio', on);
    html.classList.toggle('yfc-audio', on);
    E.audioToggle.hidden = false;
    E.audioToggle.replaceChildren(icon(on ? 'cinema' : 'headphones'), on ? 'Show video' : 'Audio only');
    if (on) { root.classList.add('show'); root.classList.remove('pinfo'); }
    if (!on || (audioFor === vid && !force)) return;
    audioFor = vid;
    const music = isMusicNow();
    const t = (music && queue.tracks.find((x) => x.id === vid)) || {};
    const pos = music ? queue.tracks.findIndex((x) => x.id === vid) : -1;
    E.aArt.replaceChildren(YF.ui.heroImg(vid, t.thumb));
    E.aBg.replaceChildren(YF.ui.heroImg(vid, t.thumb));
    E.aTitle.textContent = t.title || (meta && meta.title) || '';
    E.aArtist.textContent = t.artist || (meta && meta.author) || '';
    E.aFrom.textContent = music ? `${queue.title || 'Your queue'}  ·  ${pos + 1} of ${queue.tracks.length}` : 'Audio only';
  }

  function paintQueue() {
    if (!E.queueLabel) return;
    const pos = queue ? queue.tracks.findIndex((t) => t.id === vid) : -1;
    E.queueLabel.hidden = pos < 0;
    E.panelTitle.textContent = pos >= 0 ? 'Up Next' : 'More Like This';
    E.listBtn.title = pos >= 0 ? 'Up next in queue' : 'More Like This';
    paintAudio();
    if (pos >= 0) {
      E.queueLabel.replaceChildren(icon('music'), h('span', null, 'Playing from '), h('b', null, queue.title || 'your queue'),
        h('span', { class: 'yfc-queue-pos' }, `${pos + 1} of ${queue.tracks.length}`));
    }
  }

  function renderQueue() {
    const pos = queue.tracks.findIndex((t) => t.id === vid);
    const list = urlParam('list');
    E.panelList.replaceChildren(
      h('div', { class: 'yfc-panel-sub' }, queue.title || ''),
      ...queue.tracks.map((t, i) => h('button', {
        class: `yfc-item yfc-qitem${i === pos ? ' now' : ''}${i < pos ? ' past' : ''}`,
        onclick: () => { if (i !== pos) YF.actions.play(YF.music.asVideo(t), { source: 'queue', list }); },
      },
      h('span', { class: 'yfc-item-n' }, i === pos ? h('span', { class: 'yfc-eq', 'aria-label': 'Now playing' }, h('i'), h('i'), h('i')) : String(i + 1)),
      h('div', { class: 'yfc-item-thumb sq' }, h('img', { src: t.thumb || U.thumbFor(t.id, 'mqdefault'), alt: '', loading: 'lazy' }), h('div', { class: 'yfc-item-play' }, icon('play'))),
      h('div', { class: 'yfc-item-body' },
        h('div', { class: 'yfc-item-title' }, t.title),
        h('div', { class: 'yfc-item-meta' }, h('span', null, t.artist || ''), t.duration ? h('span', null, U.fmtClock(t.duration)) : null)))));
    const now = E.panelList.querySelector('.now');
    if (now) requestAnimationFrame(() => now.scrollIntoView({ block: 'center' }));
  }

  function renderPanel() {
    if (queue && queue.tracks.some((t) => t.id === vid)) { renderQueue(); return; }
    if (!picks) { E.panelList.replaceChildren(h('div', { class: 'yfc-panel-empty' }, 'Finding picks for you…')); return; }
    if (!picks.length) { E.panelList.replaceChildren(h('div', { class: 'yfc-panel-empty' }, 'Nothing similar found.')); return; }
    E.panelList.replaceChildren(...picks.map((v, i) => h('button', { class: 'yfc-item', onclick: () => YF.actions.play(v, { source: 'cinema-panel' }) },
      h('span', { class: 'yfc-item-n' }, String(i + 1)),
      h('div', { class: 'yfc-item-thumb' },
        h('img', { src: v.thumb || U.thumbFor(v.id, 'mqdefault'), alt: '', loading: 'lazy' }),
        v.duration ? h('span', { class: 'yf-dur' }, U.fmtClock(v.duration)) : null,
        h('div', { class: 'yfc-item-play' }, icon('play'))),
      h('div', { class: 'yfc-item-body' },
        h('div', { class: 'yfc-item-title' }, v.title),
        h('div', { class: 'yfc-item-meta' },
          v._match ? h('span', { class: 'yf-match' }, `${v._match}% Match`) : null,
          h('span', null, v.channel || '')),
        v._why ? h('div', { class: 'yfc-item-why' }, v._why) : null))));
  }

  function paint() {
    if (!root) return;
    const v = video();
    const p = player();
    root.classList.toggle('ad', adShowing());
    html.classList.toggle('yfc-controls', root.classList.contains('show'));
    if (!v) return;

    const live = isLive(v);
    root.classList.toggle('is-live', live);
    E.live.hidden = !live;
    const dur = Number.isFinite(v.duration) ? v.duration : 0;
    const t = scrub ? scrub.t : v.currentTime;
    if (!live && !scrub) paintProgress(t, dur);
    if (dur && v.buffered && v.buffered.length) {
      let end = 0;
      for (let i = 0; i < v.buffered.length; i++) if (v.buffered.start(i) <= v.currentTime + 1) end = Math.max(end, v.buffered.end(i));
      E.buf.style.width = `${U.clamp(end / dur, 0, 1) * 100}%`;
    }
    E.remaining.textContent = live ? '' : dur ? U.fmtClock(Math.max(0, dur - t)) : '';

    const paused = v.paused || v.ended;
    root.classList.toggle('is-paused', paused);
    root.classList.toggle('is-ended', !!v.ended || (dur > 0 && dur - v.currentTime < 0.6));
    E.play.replaceChildren(icon(paused ? 'play' : 'pause'));
    E.play.title = paused ? 'Play (Space)' : 'Pause (Space)';
    if (!E.volPop.matches(':hover')) paintVolume(v.volume, v.muted);

    const cc = ccButton();
    const ccOk = !!cc && cc.style.display !== 'none';
    E.cc.disabled = !ccOk;
    E.cc.classList.toggle('on', ccOk && cc.getAttribute('aria-pressed') === 'true');
    E.fs.replaceChildren(icon(document.fullscreenElement ? 'fsExit' : 'fs'));
    E.next.disabled = !urlParam('list') && !nextItem();
    if (forcedRate && !adShowing() && Math.abs(v.playbackRate - forcedRate) > 0.01) {
      // YouTube resets the rate on a new video or after an ad: re-apply it. If it
      // keeps resetting (the stream can't keep up), step down instead of looping.
      const now = Date.now();
      forceResets = forceResets.filter((t) => now - t < 10000);
      forceResets.push(now);
      if (forceResets.length >= 3) {
        const was = forcedRate;
        const lower = [...SPEEDS].reverse().find((s) => s < was && s <= 8) || 2;
        forceResets = [];
        setRate(lower);
        toastHere(`YouTube couldn't keep up at ${fmtRate(was)}×, so it's playing at ${fmtRate(lower)}×`);
      } else {
        v.playbackRate = forcedRate;
      }
    }
    paintSpeed(v.playbackRate);
    if (p) root.classList.toggle('buffering', !paused && v.readyState < 3);

    // "You're watching" after a few seconds paused.
    if (paused && !v.ended && !scrub) {
      if (!pausedSince) pausedSince = Date.now();
      if (Date.now() - pausedSince > PAUSE_INFO_AFTER && !root.classList.contains('panel-open') && meta && !root.classList.contains('audio')) {
        root.classList.add('pinfo');
        root.classList.remove('show');
      }
    } else {
      pausedSince = 0;
      root.classList.remove('pinfo');
    }

    // Up next countdown.
    hookEnded(v);
    const left = dur - v.currentTime;
    if (upNextArmed(v) && left <= UP_NEXT_AT) {
      const n = nextItem();
      if (E.upNext.hidden || E.upNext.dataset.id !== n.id) {
        E.upNext.dataset.id = n.id;
        E.unImg.src = n.thumb || U.thumbFor(n.id, 'mqdefault');
        E.unTitle.textContent = n.title;
        E.upNext.hidden = false;
      }
      E.unCount.textContent = `in ${Math.max(0, Math.ceil(left))}s`;
      E.unFill.style.width = `${U.clamp(1 - left / UP_NEXT_AT, 0, 1) * 100}%`;
      // Hand off just before the end: YouTube may reset the player on "ended".
      if ((v.ended || (left <= 0.6 && !v.paused)) && !navigatingNext) playNext();
    } else if (!E.upNext.hidden) {
      E.upNext.hidden = true;
    }
  }

  function upNextArmed(v) {
    const dur = v && Number.isFinite(v.duration) ? v.duration : 0;
    return !!(dur > 60 && !isLive(v) && !urlParam('list') && !upNextCancelled && !adShowing() && nextItem());
  }

  const hookedVideos = new WeakSet();
  function hookEnded(v) {
    if (hookedVideos.has(v)) return;
    hookedVideos.add(v);
    v.addEventListener('ended', () => {
      if (active && !navigatingNext && upNextArmed(v)) playNext();
    });
  }

  // ---------------- data ----------------
  async function loadVideo(id) {
    vid = id;
    meta = null;
    sb = null;
    picks = null;
    upNextCancelled = false;
    navigatingNext = false;
    const q = YF.music && YF.music.readQueue();
    queue = q && q.tracks && q.tracks.some((t) => t.id === id) ? q : null;
    paintQueue();
    paintRating();
    if (E.upNext) E.upNext.hidden = true;
    if (E.title) E.title.replaceChildren();
    for (let i = 0; i < 20 && vid === id; i++) {
      try {
        const m = await YF.api.playerInfo();
        if (m && m.videoId === id) { meta = m; break; }
      } catch {}
      await U.sleep(400);
    }
    if (vid !== id) return;
    if (meta) { sb = parseStoryboard(meta.storyboard); paintTitle(); applyQuality(); paintRating(); if (audioOn()) paintAudio(true); }
    try {
      const r = await YF.watch.relatedFor(id);
      if (vid !== id) return;
      picks = r.picks;
      syncRatingFromYouTube(id, r.likeStatus);
      if (meta) {
        if (!meta.description && r.description) meta.description = r.description;
        if (r.channel) { meta.avatar = r.channel.avatar || null; meta.subs = r.channel.subs || ''; }
        paintTitle();
      }
    } catch { picks = []; }
    if (root && root.classList.contains('panel-open')) renderPanel();
  }

  // ---------------- keyboard ----------------
  function onKey(e) {
    if (!active || e.metaKey || e.ctrlKey || e.altKey) return;
    const t = e.target;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    const k = e.key;
    let handled = true;
    if (k === ' ' || k === 'k' || k === 'K') togglePlay();
    else if (k === 'ArrowLeft' || k === 'j' || k === 'J') seekBy(-10);
    else if (k === 'ArrowRight' || k === 'l' || k === 'L') seekBy(10);
    else if (k === 'ArrowUp') volumeBy(0.1);
    else if (k === 'ArrowDown') volumeBy(-0.1);
    else if (k === 'm' || k === 'M') toggleMute();
    else if (k === 'f' || k === 'F') toggleFullscreen();
    else if (k === 'c' || k === 'C') toggleCaptions();
    else if (k === 'N' && e.shiftKey) playNext();
    else if (k === '>' || k === '.' && e.shiftKey) stepRate(1);
    else if (k === '<' || k === ',' && e.shiftKey) stepRate(-1);
    else if (k === 'Escape' && (root.classList.contains('panel-open') || menuOpen())) { root.classList.remove('panel-open'); closeMenus(); }
    else handled = false;
    if (handled) { e.preventDefault(); e.stopImmediatePropagation(); wake(); }
  }

  // ---------------- lifecycle ----------------
  function leave() {
    active = false;
    clearTimeout(holdTimer);
    if (hold) endHold();
    html.classList.remove('yf-cinema', 'yfc-controls', 'yfc-audio');
    audioFor = null;
    audioManual = false;
    clearInterval(tickTimer);
    clearTimeout(hideTimer);
    tickTimer = null;
    window.removeEventListener('keydown', onKey, true);
    if (root) root.remove();
    root = null;
    nudgeLayout();
  }

  YF.cinema = {
    get active() { return active; },
    enter() {
      const id = urlParam('v');
      if (!enabledSetting() || !id) { if (active) leave(); return; }
      if (suspended.has(id)) { if (active) leave(); vid = id; showReturnButton(); return; }
      hideReturnButton();
      if (!active) {
        active = true;
        html.classList.add('yf-cinema');
        build();
        paintQueue();
        paintRating();
        window.addEventListener('keydown', onKey, true);
        tickTimer = setInterval(paint, 250);
        nudgeLayout();
        wake();
      }
      if (id !== vid || !meta) loadVideo(id);
    },
    exit() {
      hideReturnButton();
      if (active) leave();
      if (document.fullscreenElement === html) document.exitFullscreen().catch(() => {});
      vid = null;
    },
  };
})();

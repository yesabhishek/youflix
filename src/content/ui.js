// UI components. All DOM is built with createElement (YouTube enforces
// Trusted Types, and titles are untrusted text), never innerHTML.
(() => {
  const YF = window.YF;
  const U = YF.util;
  const { h, icon } = U;

  const root = () => YF.app.root;
  const act = () => YF.actions;

  // ---------------- layout ----------------
  function perRow() {
    const w = (root() && root().clientWidth) || window.innerWidth;
    if (w >= 1500) return 6;
    if (w >= 1100) return 5;
    if (w >= 800) return 4;
    if (w >= 500) return 3;
    return 2;
  }

  const sliders = new Set();
  function relayout() {
    if (!root()) return;
    root().style.setProperty('--per', String(perRow()));
    for (const s of [...sliders]) {
      if (!s.isConnected) { sliders.delete(s); continue; }
      s._update();
    }
  }

  // Swap a missing maxres thumbnail (YouTube serves a 120px placeholder) for a smaller one.
  function heroImg(id, fallback, cls) {
    const chain = [U.thumbFor(id, 'maxresdefault'), U.thumbFor(id, 'hq720'), fallback, U.thumbFor(id, 'hqdefault')].filter(Boolean);
    let i = 0;
    const img = h('img', { class: cls || null, alt: '', decoding: 'async', src: chain[0] });
    const next = () => { if (++i < chain.length) img.src = chain[i]; };
    img.addEventListener('load', () => { if (img.naturalWidth && img.naturalWidth < 200) next(); });
    img.addEventListener('error', next);
    return img;
  }

  function thumbImg(v) {
    const img = h('img', { src: v.thumb || U.thumbFor(v.id, 'hqdefault'), alt: '', loading: 'lazy', decoding: 'async' });
    img.addEventListener('error', () => {
      const fb = U.thumbFor(v.id, 'hqdefault');
      if (img.src !== fb) img.src = fb;
    }, { once: true });
    return img;
  }

  function badges(v) {
    const out = [];
    if (v.live) out.push(h('span', { class: 'yf-live' }, 'LIVE'));
    else if (v.duration) out.push(h('span', { class: 'yf-dur' }, U.fmtClock(v.duration)));
    if (v.ageDays != null && v.ageDays <= 2 && !v.progress) out.push(h('span', { class: 'yf-new' }, 'NEW'));
    return out;
  }

  function progressBar(frac) {
    return h('div', { class: 'yf-prog' }, h('i', { style: { width: `${Math.round(U.clamp(frac, 0, 1) * 100)}%` } }));
  }

  // Title (clamped to two lines on its own) plus an optional one-line subtitle,
  // so the subtitle can never be clipped into the progress bar.
  function caption(title, sub) {
    return h('div', { class: 'yf-cap' },
      h('div', { class: 'yf-cap-title' }, title),
      sub ? h('div', { class: 'yf-cap-sub' }, sub) : null);
  }

  // ---------------- tile ----------------
  function tile(v, opts = {}) {
    const kind = opts.kind || '';
    const thumb = h('div', { class: 'yf-thumb' }, thumbImg(v), badges(v));
    const el = h('div', { class: `yf-tile${kind === 'continue' ? ' cw' : ''}`, dataset: { id: v.id, ch: YF.engine.chKey(v) || '' } });
    if (kind === 'continue') {
      const left = v.duration ? Math.max(1, Math.round((v.duration - (v.resumeAt || 0)) / 60)) : null;
      thumb.classList.add('has-prog');
      thumb.append(
        caption(v.title, left ? `${left} min left` : null),
        progressBar(v.progress || 0),
      );
    } else {
      const sub = opts.meta
        ? [v.live ? 'LIVE' : null, v.channel, v.ageDays != null ? U.fmtAge(v.ageDays) : null, v.views != null ? `${U.fmtCount(v.views)} views` : null].filter(Boolean).join(' · ')
        : null;
      thumb.append(caption(v.title, sub));
      if (v.progress && v.progress > 0.03) { thumb.classList.add('has-prog'); thumb.append(progressBar(v.progress)); }
    }
    thumb.addEventListener('click', () => act().play(v, { source: opts.source }));
    if (!opts.noQuick) thumb.append(quickActions(v, el, kind));
    attachPop(el, thumb, v, opts);
    if (kind === 'top10') {
      const wrap = h('div', { class: 'yf-t10' }, h('div', { class: 'yf-t10-num', 'aria-hidden': 'true' }, String(opts.rank)), thumb);
      el.append(wrap);
    } else {
      el.append(thumb);
    }
    return el;
  }

  // Small buttons on the artwork itself (top right), reachable before the hover
  // card opens: Mark as watched, and Remove / Not interested.
  function quickActions(v, el, kind) {
    const cont = kind === 'continue';
    const qa = h('div', { class: 'yf-qa' },
      h('button', {
        class: 'yf-qa-btn', title: 'Mark as watched', 'aria-label': 'Mark as watched',
        onclick: (e) => { e.stopPropagation(); act().markWatched(v, el); },
      }, icon('watched')),
      h('button', {
        class: 'yf-qa-btn', title: cont ? 'Remove from Continue Watching' : 'Not interested',
        'aria-label': cont ? 'Remove from Continue Watching' : 'Not interested',
        onclick: (e) => { e.stopPropagation(); if (cont) act().removeFromContinue(v, el); else act().notInterested(v); },
      }, icon(cont ? 'close' : 'hide')));
    // Pointing at these must never open the hover card on top of them.
    qa.addEventListener('mouseenter', () => { el._noPop = true; clearTimeout(popTimer); popTimer = null; });
    qa.addEventListener('mouseleave', () => { el._noPop = false; });
    qa.addEventListener('click', (e) => e.stopPropagation());
    return qa;
  }

  // ---------------- hover preview card ----------------
  // Opens after a deliberate pause (not on a pass-over), so the quick actions on
  // the artwork stay reachable. Once one card is open, neighbours open faster.
  const POP_DELAY = 900;
  const POP_DELAY_WARM = 260;
  let popTimer = null;
  let pop = null;
  let popAnchor = null;

  function attachPop(tileEl, anchor, v, opts) {
    const arm = () => {
      clearTimeout(popTimer);
      if (tileEl._noPop) return;
      popTimer = setTimeout(() => { if (!tileEl._noPop && tileEl.matches(':hover')) showPop(anchor, v, opts); }, pop ? POP_DELAY_WARM : POP_DELAY);
    };
    tileEl.addEventListener('mouseenter', arm);
    // Re-arm after leaving the quick actions (moving within the tile).
    tileEl.addEventListener('mousemove', () => { if (!pop && !tileEl._noPop && !popTimer) arm(); });
    tileEl.addEventListener('mouseleave', (e) => {
      clearTimeout(popTimer);
      popTimer = null;
      if (pop && e.relatedTarget && pop.contains(e.relatedTarget)) return;
      if (popAnchor === anchor) setTimeout(() => { if (pop && !pop.matches(':hover')) closePop(); }, 40);
    });
  }

  function closePop() {
    clearTimeout(popTimer);
    popTimer = null;
    if (pop) pop.remove();
    pop = null;
    popAnchor = null;
  }

  function showPop(anchor, v, opts) {
    popTimer = null;
    if (!anchor.isConnected || !root() || root().hidden) return;
    closePop();
    const R = root();
    const rr = R.getBoundingClientRect();
    const r = anchor.getBoundingClientRect();
    const vw = R.clientWidth;
    const w = Math.max(300, Math.min(r.width * 1.5, 440));
    let left = r.left - rr.left + r.width / 2 - w / 2;
    let origin = '';
    const edge = vw * 0.04;
    if (left < edge) { left = Math.max(r.left - rr.left, 8); origin = 'o-left'; }
    if (left + w > vw - edge) { left = Math.min(r.right - rr.left, vw - 8) - w; origin = 'o-right'; }
    const mediaH = (w * 9) / 16;
    const top = r.top - rr.top + R.scrollTop - (mediaH - r.height) / 2;

    const media = h('div', { class: 'yf-thumb' }, thumbImg(v), badges(v));
    if (v.progress && v.progress > 0.03) media.append(progressBar(v.progress));
    media.addEventListener('click', () => act().play(v));
    if (v.anim) {
      const anim = h('img', { class: 'yf-anim', alt: '', src: v.anim });
      anim.addEventListener('load', () => anim.classList.add('on'));
      setTimeout(() => media.append(anim), 650);
    }
    const card = h('div', { class: `yf-pop ${origin}`, style: { left: `${left}px`, top: `${top}px`, width: `${w}px` } },
      media,
      h('div', { class: 'yf-pop-info' },
        actionsRow(v, { compact: true, kind: opts.kind, tileEl: anchor.closest('.yf-tile') }),
        metaLine(v),
        h('div', { class: 'yf-pop-title' }, v.title),
        h('div', { class: 'yf-pop-sub' },
          v.channel ? h('a', { onclick: () => v.channelId && act().openChannel(v.channelId, v.channel) }, v.channel) : null,
          v._why ? h('span', { class: 'yf-why' }, v._why) : null,
        ),
      ),
    );
    card.addEventListener('mouseleave', (e) => {
      if (e.relatedTarget && anchor.contains(e.relatedTarget)) return;
      closePop();
    });
    R.querySelector('.yf-pop-layer').append(card);
    pop = card;
    popAnchor = anchor;
  }

  function metaLine(v, { big } = {}) {
    const bits = [];
    if (v._match) bits.push(h('span', { class: 'yf-match' }, `${v._match}% Match`));
    if (v.ageDays != null && v.ageDays <= 2) bits.push(h('span', { class: 'yf-chip red' }, 'NEW'));
    if (v.live) bits.push(h('span', { class: 'yf-chip red' }, 'LIVE'));
    else if (v.duration) bits.push(h('span', null, U.fmtLength(v.duration)));
    if (v.views != null) bits.push(h('span', null, `${U.fmtCount(v.views)} views`));
    if (v.ageDays != null) bits.push(h('span', null, U.fmtAge(v.ageDays)));
    if (big && (v.duration || 0) >= 1200) bits.push(h('span', { class: 'yf-chip' }, 'HD'));
    return h('div', { class: 'yf-meta' }, bits);
  }

  // Netflix-style rating: one button showing your rating; hover (or focus) opens
  // a pill with "Not for me", "I like this" and "Love this!".
  const RATINGS = [
    { value: -1, label: 'Not for me', icon: () => icon('down') },
    { value: 1, label: 'I like this', icon: () => icon('up') },
    { value: 2, label: 'Love this!', icon: () => loveIcon() },
  ];
  function loveIcon() {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('class', 'yf-ic');
    for (const [tx, ty] of [[-1.5, 4], [7.5, -1]]) {
      const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      p.setAttribute('d', U.ICON_PATHS.up);
      p.setAttribute('fill', 'currentColor');
      p.setAttribute('transform', `translate(${tx} ${ty}) scale(.7)`);
      svg.appendChild(p);
    }
    return svg;
  }
  function ratingControl(v, { cls = 'yf-circ', onRate } = {}) {
    const S = YF.store;
    const main = h('button', { class: `${cls} yf-rate-main`, 'aria-haspopup': 'true' });
    const pill = h('div', { class: 'yf-rate-pill', role: 'group', 'aria-label': 'Rate this video' });
    const wrap = h('div', { class: 'yf-rate' }, main, pill);
    function paint() {
      const cur = S.feedbackOf(v.id);
      const r = RATINGS.find((x) => x.value === cur);
      main.replaceChildren(r ? r.icon() : icon('up'));
      main.classList.toggle('on', !!r);
      main.title = r ? `Rated: ${r.label}` : 'Rate';
      pill.replaceChildren(...RATINGS.map((x) => {
        const b = h('button', { class: `yf-rate-opt${cur === x.value ? ' on' : ''}`, title: x.label, 'aria-label': x.label, 'aria-pressed': String(cur === x.value) }, x.icon(), h('span', { class: 'yf-rate-tip' }, x.label));
        b.addEventListener('click', (e) => {
          e.stopPropagation();
          act().rate(v, x.value, onRate ? { toast: onRate } : undefined);
          paint();
          wrap.classList.remove('open');
        });
        return b;
      }));
    }
    main.addEventListener('click', (e) => { e.stopPropagation(); wrap.classList.toggle('open'); });
    wrap.addEventListener('mouseenter', () => wrap.classList.add('open'));
    wrap.addEventListener('mouseleave', () => wrap.classList.remove('open'));
    paint();
    wrap._paint = paint;
    return wrap;
  }

  // Three labelled thumbs side by side (pause screen and end of a video).
  function rateButtons(v, { toast: say } = {}) {
    const S = YF.store;
    const wrap = h('div', { class: 'yf-rate-row', role: 'group', 'aria-label': 'Rate this video' });
    function paint() {
      const cur = S.feedbackOf(v.id);
      wrap.replaceChildren(...RATINGS.map((x) => h('button', {
        class: `yf-rate-big${cur === x.value ? ' on' : ''}`, title: x.label, 'aria-label': x.label, 'aria-pressed': String(cur === x.value),
        onclick: (e) => { e.stopPropagation(); act().rate(v, x.value, say ? { toast: say } : undefined); paint(); },
      }, h('span', { class: 'yf-rate-big-ic' }, x.icon()), h('span', { class: 'yf-rate-big-label' }, x.label))));
    }
    paint();
    wrap._paint = paint;
    return wrap;
  }

  function actionsRow(v, { compact, onInfo, kind, tileEl } = {}) {
    const S = YF.store;
    const listBtn = h('button', { class: `yf-circ${S.inMyList(v.id) ? ' on' : ''}`, title: 'Add to My List' }, icon(S.inMyList(v.id) ? 'check' : 'plus'));
    listBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const on = act().toggleList(v);
      listBtn.classList.toggle('on', on);
      listBtn.replaceChildren(icon(on ? 'check' : 'plus'));
    });
    const items = [
      h('button', { class: 'yf-circ play', title: v.resumeAt ? 'Resume' : 'Play', onclick: (e) => { e.stopPropagation(); act().play(v); } }, icon('play')),
      listBtn, ratingControl(v),
    ];
    if (compact) {
      items.push(h('button', {
        class: 'yf-circ', title: 'Mark as watched', 'aria-label': 'Mark as watched',
        onclick: (e) => { e.stopPropagation(); act().markWatched(v, tileEl); },
      }, icon('watched')));
      items.push(h('button', {
        class: 'yf-circ', title: kind === 'continue' ? 'Remove from Continue Watching' : 'Not interested',
        onclick: (e) => { e.stopPropagation(); closePop(); if (kind === 'continue' && tileEl) act().removeFromContinue(v, tileEl); else act().notInterested(v); },
      }, icon(kind === 'continue' ? 'close' : 'hide')));
      items.push(h('span', { class: 'yf-spacer' }));
      items.push(h('button', { class: 'yf-circ', title: 'More info', onclick: (e) => { e.stopPropagation(); (onInfo || act().openInfo)(v); } }, icon('more')));
    }
    return h('div', { class: 'yf-acts' }, items);
  }

  // ---------------- row ----------------
  function row(spec) {
    const items = spec.items;
    let page = 0;
    const kind = spec.kind || '';
    const track = h('div', { class: 'yf-track' },
      items.map((v, i) => tile(v, { kind, rank: i + 1, source: spec.id })));
    const pager = h('div', { class: 'yf-pager' });
    const prev = h('button', { class: 'yf-handle prev', 'aria-label': 'Previous' }, icon('left'));
    const next = h('button', { class: 'yf-handle next', 'aria-label': 'Next' }, icon('right'));
    const per = () => (kind === 'top10' ? Math.max(2, perRow() - 1) : perRow());

    const titleBits = [];
    if (spec.avatar) titleBits.push(h('img', { src: spec.avatar, alt: '' }));
    titleBits.push(h('span', null, spec.title));
    if (spec.count) titleBits.push(h('span', { class: 'yf-row-count' }, spec.count));
    if (spec.channelId) {
      titleBits.push(h('a', { class: 'yf-more', onclick: () => act().openChannel(spec.channelId, spec.title) }, 'Explore All', icon('right')));
    }
    const sec = h('section', { class: `yf-row${kind ? ` ${kind}` : ''}`, dataset: { row: spec.id } },
      h('div', { class: 'yf-row-head' }, h('h2', { class: 'yf-row-title' }, titleBits), pager),
      h('div', { class: 'yf-slider' }, prev, track, next),
    );

    function update() {
      const p = per();
      const n = track.children.length;
      const pages = Math.max(1, Math.ceil(n / p));
      page = U.clamp(page, 0, pages - 1);
      const maxShift = Math.max(0, ((n - p) / p) * 100);
      track.style.transform = `translateX(-${Math.min(page * 100, maxShift)}%)`;
      prev.hidden = page === 0;
      next.hidden = page >= pages - 1;
      if (pager.children.length !== pages || pages < 2) {
        pager.replaceChildren(...(pages > 1 ? Array.from({ length: pages }, () => h('i')) : []));
      }
      [...pager.children].forEach((d, i) => d.classList.toggle('on', i === page));
    }
    function go(d) {
      closePop();
      page += d;
      update();
      const p = per();
      YF.store.recordImpressions(items.slice(page * p, page * p + p).map((v) => v.id));
    }
    prev.addEventListener('click', () => go(-1));
    next.addEventListener('click', () => go(1));
    sec._update = update;
    sliders.add(sec);
    requestAnimationFrame(update);
    update();
    if (kind !== 'continue') YF.store.recordImpressions(items.slice(0, per()).map((v) => v.id));
    return sec;
  }

  // ---------------- billboard ----------------
  function hero(v, { kicker } = {}) {
    const media = h('div', { class: 'yf-hero-media' }, heroImg(v.id, v.thumb));
    const desc = h('p', { class: 'yf-hero-desc' }, v.desc || '');
    const playLabel = v.resumeAt ? 'Resume' : 'Play';
    const muteBtn = h('button', { class: 'yf-round', title: 'Unmute', hidden: true }, icon('mute'));
    const sec = h('section', { class: 'yf-hero' },
      media,
      h('div', { class: 'yf-hero-shade' }),
      h('div', { class: 'yf-hero-content' },
        kicker ? h('div', { class: 'yf-kicker' }, U.brandY(), kicker) : null,
        h('h1', { class: 'yf-hero-title' }, v.title),
        h('div', { class: 'yf-hero-meta' },
          v.avatar ? h('img', { src: v.avatar, alt: '' }) : null,
          h('span', null, [v.channel, v.views != null ? `${U.fmtCount(v.views)} views` : null, v.ageDays != null ? U.fmtAge(v.ageDays) : null].filter(Boolean).join('  ·  ')),
        ),
        desc,
        h('div', { class: 'yf-hero-actions' },
          h('button', { class: 'yf-btn yf-btn-play', onclick: () => act().play(v, { source: 'hero' }) }, icon('play'), playLabel),
          h('button', { class: 'yf-btn yf-btn-info', onclick: () => act().openInfo(v) }, icon('info'), 'More Info'),
        ),
      ),
      h('div', { class: 'yf-hero-side' },
        muteBtn,
        v.duration ? h('div', { class: 'yf-hero-badge' }, U.fmtLength(v.duration)) : null,
      ),
    );
    YF.store.recordImpressions([v.id]);

    // Fill the description from the watch-next payload.
    if (!v.desc) {
      YF.api.related(v.id).then((r) => {
        const text = (r.description || '').split('\n').map((s) => s.trim()).filter((s) => s && !/^https?:\/\//.test(s)).slice(0, 3).join(' ');
        desc.textContent = text;
      }).catch(() => {});
    }

    if (YF.store.settings().heroPreview && !v.live) {
      const start = v.duration && v.duration > 300 ? Math.floor(v.duration * 0.18) : 0;
      const pv = preview(v.id, start, media, { onPlaying: () => { muteBtn.hidden = false; setTimeout(() => sec.classList.add('playing-long'), 6000); } });
      muteBtn.addEventListener('click', () => {
        const muted = pv.toggleMute();
        muteBtn.replaceChildren(icon(muted ? 'mute' : 'vol'));
        muteBtn.title = muted ? 'Unmute' : 'Mute';
      });
      setTimeout(() => { if (sec.isConnected) pv.start(); }, 2200);
      sec._pv = pv;
      // Pause when scrolled away.
      const io = new IntersectionObserver(([e]) => pv.setVisible(e.intersectionRatio > 0.35), { root: root(), threshold: [0, 0.35, 0.6] });
      io.observe(sec);
    }
    return sec;
  }

  // Muted, chrome-less YouTube embed that only fades in once it is actually playing.
  // Uses youtube-nocookie so previews don't land in watch history.
  const previews = new Set();
  const EMBED_ORIGIN = 'https://www.youtube-nocookie.com';
  function preview(id, start, container, { onPlaying } = {}) {
    let frame = null;
    let muted = true;
    let visible = true;
    let ready = false;
    const post = (func, args = []) => {
      if (frame && frame.contentWindow) frame.contentWindow.postMessage(JSON.stringify({ event: 'command', func, args }), EMBED_ORIGIN);
    };
    function onMsg(e) {
      if (!frame || e.source !== frame.contentWindow || e.origin !== EMBED_ORIGIN) return;
      let d;
      try { d = typeof e.data === 'string' ? JSON.parse(e.data) : e.data; } catch { return; }
      if (!d) return;
      const state = d.event === 'onStateChange' ? d.info : d.info && d.info.playerState;
      if (state === 1 && !ready) {
        ready = true;
        container.classList.add('playing');
        if (onPlaying) onPlaying();
        if (!visible) post('pauseVideo');
      }
      if (state === 0) { container.classList.remove('playing'); }
    }
    const api = {
      start() {
        if (frame) return;
        const params = new URLSearchParams({
          autoplay: '1', mute: '1', controls: '0', playsinline: '1', rel: '0', modestbranding: '1',
          iv_load_policy: '3', disablekb: '1', fs: '0', cc_load_policy: '0', enablejsapi: '1',
          start: String(start || 0), origin: location.origin,
        });
        frame = h('iframe', {
          class: 'yf-preview', title: 'Preview', tabindex: '-1', allow: 'autoplay; encrypted-media',
          referrerpolicy: 'strict-origin-when-cross-origin',
          src: `${EMBED_ORIGIN}/embed/${encodeURIComponent(id)}?${params}`,
        });
        frame.addEventListener('load', () => {
          // Ask the player to stream state events back to us.
          frame.contentWindow.postMessage(JSON.stringify({ event: 'listening', id: 1, channel: 'widget' }), EMBED_ORIGIN);
        });
        window.addEventListener('message', onMsg);
        container.append(frame);
        previews.add(api);
      },
      toggleMute() { muted = !muted; post(muted ? 'mute' : 'unMute'); return muted; },
      setVisible(on) { visible = on; if (ready) post(on ? 'playVideo' : 'pauseVideo'); },
      stop() {
        window.removeEventListener('message', onMsg);
        if (frame) frame.remove();
        frame = null;
        ready = false;
        container.classList.remove('playing');
        previews.delete(api);
      },
    };
    return api;
  }
  function stopPreviews() { [...previews].forEach((p) => p.stop()); }
  function pausePreviews() { previews.forEach((p) => p.setVisible(false)); }

  // ---------------- modal ----------------
  let modal = null;
  function closeModal() {
    if (!modal) return;
    if (modal._pv) modal._pv.stop();
    modal.remove();
    modal = null;
    if (root()) root().classList.remove('yf-locked');
    document.removeEventListener('keydown', onModalKey, true);
  }
  function onModalKey(e) { if (e.key === 'Escape') { e.stopPropagation(); closeModal(); } }

  function openModal(content, { onClose } = {}) {
    closePop();
    closeModal();
    pausePreviews();
    const box = h('div', { class: 'yf-modal', role: 'dialog', 'aria-modal': 'true' },
      h('button', { class: 'yf-modal-close', 'aria-label': 'Close', onclick: () => closeModal() }, icon('close')),
      content);
    const wrap = h('div', { class: 'yf-modal-wrap' }, box);
    wrap.addEventListener('mousedown', (e) => { if (e.target === wrap) closeModal(); });
    root().append(wrap);
    root().classList.add('yf-locked');
    document.addEventListener('keydown', onModalKey, true);
    modal = wrap;
    modal._onClose = onClose;
    return wrap;
  }

  function infoModal(v) {
    const heroBox = h('div', { class: 'yf-modal-hero' }, heroImg(v.id, v.thumb),
      h('div', { class: 'yf-modal-hero-content' },
        h('h1', { class: 'yf-modal-title' }, v.title),
        h('div', { class: 'yf-acts' },
          h('button', { class: 'yf-btn yf-btn-play', onclick: () => act().play(v, { source: 'modal' }) }, icon('play'), v.resumeAt ? 'Resume' : 'Play'),
          [...actionsRow(v).children].filter((c) => !c.classList.contains('play')),
        ),
      ),
    );
    const desc = h('div', { class: 'yf-desc' }, v.desc || '');
    const more = h('button', { class: 'yf-link', hidden: true, onclick: () => { desc.classList.toggle('open'); more.textContent = desc.classList.contains('open') ? 'Show less' : 'Show more'; } }, 'Show more');
    const chLink = v.channel
      ? h('a', { onclick: () => { closeModal(); v.channelId && act().openChannel(v.channelId, v.channel); } }, v.channel)
      : h('span', null, '—');
    const blockBtn = v.channel ? h('button', { class: 'yf-link', style: { color: '#8c8c8c', fontWeight: '400' }, onclick: () => { act().blockChannel(v); closeModal(); } }, `Don't recommend ${v.channel}`) : null;
    const right = h('div', null,
      h('div', { class: 'yf-kv' }, 'Channel: ', chLink),
      v.views != null ? h('div', { class: 'yf-kv' }, 'Views: ', h('span', null, Number(v.views).toLocaleString())) : null,
      v.ageDays != null ? h('div', { class: 'yf-kv' }, 'Published: ', h('span', null, U.fmtAge(v.ageDays))) : null,
      v._why ? h('div', { class: 'yf-kv' }, 'Why you\'re seeing this: ', h('span', null, v._why)) : null,
      blockBtn,
    );
    const mlt = h('div', { class: 'yf-mlt' }, Array.from({ length: 6 }, () => h('div', { class: 'yf-skel', style: { aspectRatio: '4/3.4' } })));
    const body = h('div', { class: 'yf-modal-body' },
      h('div', { class: 'yf-cols' }, h('div', null, metaLine(v, { big: true }), desc, more), right),
      h('h3', { class: 'yf-section-title' }, 'More Like This'),
      mlt,
    );
    const wrap = openModal(h('div', null, heroBox, body));

    YF.api.related(v.id).then((r) => {
      if (!wrap.isConnected) return;
      if (r.description) {
        desc.textContent = r.description;
        requestAnimationFrame(() => {
          if (desc.scrollHeight > desc.clientHeight + 4) { desc.classList.add('long'); more.hidden = false; }
        });
      }
      const scored = YF.app.score(r.items);
      const top = YF.engine.pick(scored, 12, { perChannel: 3 });
      mlt.replaceChildren(...(top.length ? top.map(card) : [h('div', { style: { color: '#8c8c8c' } }, 'Nothing similar found.')]));
    }).catch(() => mlt.replaceChildren(h('div', { style: { color: '#8c8c8c' } }, 'Couldn\'t load similar videos.')));

    if (YF.store.settings().heroPreview && !v.live) {
      const pv = preview(v.id, v.resumeAt || (v.duration > 300 ? Math.floor(v.duration * 0.2) : 0), heroBox);
      setTimeout(() => wrap.isConnected && pv.start(), 900);
      wrap._pv = pv;
    }
  }

  function card(v) {
    const listBtn = h('button', { class: `yf-circ yf-small-circ${YF.store.inMyList(v.id) ? ' on' : ''}`, title: 'Add to My List' }, icon(YF.store.inMyList(v.id) ? 'check' : 'plus'));
    listBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const on = act().toggleList(v);
      listBtn.classList.toggle('on', on);
      listBtn.replaceChildren(icon(on ? 'check' : 'plus'));
    });
    return h('div', { class: 'yf-card', onclick: () => act().play(v, { source: 'mlt' }) },
      h('div', { class: 'yf-thumb' }, thumbImg(v), badges(v)),
      h('div', { class: 'yf-card-body' },
        h('div', { class: 'yf-card-top' },
          h('div', { class: 'yf-meta', style: { marginTop: '0' } }, v._match ? h('span', { class: 'yf-match' }, `${v._match}% Match`) : null, v.ageDays != null ? h('span', null, U.fmtAge(v.ageDays)) : null),
          listBtn),
        h('div', { class: 'yf-card-title' }, v.title),
        h('div', { class: 'yf-card-ch' }, v.channel || ''),
      ),
    );
  }

  // ---------------- taste panel ----------------
  function tastePanel(P) {
    const ex = YF.engine.explain(P);
    const max = Math.max(1, ...ex.channels.map((c) => c.w));
    const bars = h('div', { class: 'yf-bars' }, ex.channels.map((c) => {
      const line = h('div', { class: 'yf-bar' },
        h('span', null, c.name),
        h('i', { style: { width: `${Math.max(4, (c.w / max) * 100)}%` } }),
        h('button', { onclick: () => { act().blockChannel({ channelId: c.key.startsWith('n:') ? null : c.key, channel: c.name }); line.remove(); } }, 'Not interested'));
      return line;
    }));
    const negatives = ex.negatives.filter((n) => n.blocked);
    const content = h('div', { class: 'yf-taste' },
      h('h2', null, 'Your Taste Profile'),
      h('p', { class: 'lede' }, `Built on this computer from ${ex.evidence} signals: subscriptions, likes, watch history, how much of each video you finish, and your thumbs. Each profile has its own, and it never leaves your browser.`),
      h('h3', { class: 'yf-section-title' }, 'Channels you love'),
      ex.channels.length ? bars : h('p', { style: { color: '#8c8c8c' } }, 'Watch a few videos and this fills in.'),
      h('h3', { class: 'yf-section-title' }, 'Topics you\'re into'),
      h('div', { class: 'yf-pills' }, ex.topics.length ? ex.topics.map((t) => h('span', { class: 'yf-pill' }, t.label)) : h('span', { style: { color: '#8c8c8c' } }, 'Not enough data yet.')),
      h('h3', { class: 'yf-section-title' }, 'Preferred video length'),
      h('div', { class: 'yf-pills' }, h('span', { class: 'yf-pill' }, `Around ${U.fmtLength(ex.prefDur)}`)),
      negatives.length ? h('h3', { class: 'yf-section-title' }, 'Hidden channels') : null,
      negatives.length ? h('div', { class: 'yf-pills' }, negatives.map((n) => {
        const pill = h('button', { class: 'yf-pill', title: 'Show again', onclick: () => { YF.store.unblockChannel(n.key); pill.remove(); toast(`${n.name} can be recommended again`); } }, `${n.name}  ×`);
        return pill;
      })) : null,
      h('div', { style: { display: 'flex', gap: '12px', marginTop: '32px', flexWrap: 'wrap' } },
        h('button', { class: 'yf-ghost', onclick: () => { closeModal(); act().refresh(); } }, 'Refresh recommendations'),
        h('button', { class: 'yf-ghost', onclick: async () => { if (confirm('Forget your thumbs, clicks and hidden channels? Watch progress is kept.')) { await YF.store.resetTaste(); closeModal(); act().refresh(); toast('Taste profile reset'); } } }, 'Reset taste profile'),
      ),
    );
    openModal(content);
  }

  // ---------------- grids, skeletons, misc ----------------
  function grid(items, opts = {}) {
    return h('div', { class: 'yf-grid' }, items.map((v) => tile(v, opts)));
  }

  // Grid that keeps loading continuation pages as you scroll.
  function infiniteGrid(first, loadMore, opts = {}) {
    const g = h('div', { class: 'yf-grid' });
    const sentinel = h('div', { class: 'yf-sentinel' });
    const spinner = h('div', { class: 'yf-loading-more', hidden: true }, h('div', { class: 'yf-spin' }));
    const seen = new Set();
    let cont = first.continuation;
    let busy = false;
    const add = (items) => {
      const fresh = (opts.transform ? opts.transform(items) : items).filter((v) => !seen.has(v.id) && seen.add(v.id));
      g.append(...fresh.map((v) => tile(v, opts)));
      return fresh.length;
    };
    add(first.items);
    async function maybeLoad() {
      if (busy || !cont || !sentinel.isConnected) return;
      const rect = sentinel.getBoundingClientRect();
      if (rect.top > window.innerHeight + 900) return;
      busy = true;
      spinner.hidden = false;
      try {
        let tries = 0;
        let added = 0;
        while (cont && added < 6 && tries++ < 4) {
          const r = await loadMore(cont);
          cont = r.continuation;
          added += add(r.items);
        }
      } catch (e) { YF.log('load more failed', e); cont = null; }
      busy = false;
      spinner.hidden = true;
      if (cont) requestAnimationFrame(maybeLoad);
    }
    const io = new IntersectionObserver(() => maybeLoad(), { root: root(), rootMargin: '900px' });
    requestAnimationFrame(() => io.observe(sentinel));
    return h('div', { class: 'yf-grid-wrap' }, g, spinner, sentinel);
  }

  function skeletonRows(n = 3, withHero = true) {
    const out = [];
    if (withHero) {
      out.push(h('div', { class: 'yf-hero-skel' },
        h('div', { class: 'yf-skel', style: { bottom: '46%', width: '34%', height: '7%' } }),
        h('div', { class: 'yf-skel', style: { bottom: '39%', width: '24%', height: '3%' } }),
        h('div', { class: 'yf-skel', style: { bottom: '31%', width: '18%', height: '5%' } })));
    }
    const rows = h('div', { class: withHero ? 'yf-rows' : '' });
    for (let i = 0; i < n; i++) {
      rows.append(h('div', { class: 'yf-skel-row' },
        h('div', { class: 'yf-skel title' }),
        h('div', { class: 'tiles' }, Array.from({ length: perRow() }, () => h('div', { class: 'yf-skel' })))));
    }
    out.push(rows);
    return out;
  }

  let toastEl = null;
  let toastTimer = null;
  function toast(msg) {
    if (!root()) return;
    if (!toastEl || !toastEl.isConnected) { toastEl = h('div', { class: 'yf-toast', role: 'status' }); root().append(toastEl); }
    toastEl.textContent = msg;
    requestAnimationFrame(() => toastEl.classList.add('on'));
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('on'), 2600);
  }

  function errorBox(err, retry) {
    return h('div', { class: 'yf-error' },
      h('h3', { style: { color: '#fff', fontSize: '22px' } }, 'YouTube didn\'t answer'),
      h('p', null, String((err && err.message) || err || 'Unknown error')),
      retry ? h('button', { class: 'yf-ghost', onclick: retry }, 'Try again') : null);
  }

  YF.ui = {
    ratingControl, rateButtons, RATINGS,
    perRow, relayout, tile, row, hero, grid, infiniteGrid, card, infoModal, tastePanel, openModal, closeModal,
    closePop, skeletonRows, toast, errorBox, stopPreviews, pausePreviews, metaLine, heroImg,
    get modalOpen() { return !!modal; },
  };
})();

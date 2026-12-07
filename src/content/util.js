// Shared helpers. Everything hangs off window.YF (content-script world only).
(() => {
  const YF = (window.YF = window.YF || {});

  // ---------- YouTube text formats ----------
  function txt(t) {
    if (!t) return '';
    if (typeof t === 'string') return t;
    if (t.simpleText != null) return String(t.simpleText);
    if (Array.isArray(t.runs)) return t.runs.map((r) => r.text || '').join('');
    if (t.content != null) return String(t.content);
    return '';
  }

  // "1.8B", "1.8 billion views", "3.6M views", "1,234 views", "12K watching", "No views"
  function parseCount(s) {
    if (!s) return null;
    s = String(s).toLowerCase().replace(/,/g, '');
    if (/^no\b/.test(s)) return 0;
    const m = s.match(/(\d+(?:\.\d+)?)\s*(k|m|b|thousand|million|billion|lakh|crore)?/);
    if (!m) return null;
    const n = parseFloat(m[1]);
    const mult = { k: 1e3, thousand: 1e3, m: 1e6, million: 1e6, b: 1e9, billion: 1e9, lakh: 1e5, crore: 1e7 }[m[2]] || 1;
    return Math.round(n * mult);
  }

  // "3 days ago", "17y ago", "Streamed 2 weeks ago", "5mo ago" -> days
  function parseAgeDays(s) {
    if (!s) return null;
    s = String(s).toLowerCase();
    const m = s.match(/(\d+(?:\.\d+)?)\s*(years?|yrs?|y|months?|mo|weeks?|wks?|w|days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b/);
    if (!m) return /just now|moments? ago/.test(s) ? 0 : null;
    const n = parseFloat(m[1]);
    const u = m[2];
    if (/^y/.test(u)) return n * 365;
    if (/^mo/.test(u)) return n * 30;
    if (/^w/.test(u)) return n * 7;
    if (/^d/.test(u)) return n;
    if (/^h/.test(u)) return n / 24;
    if (/^m/.test(u)) return n / 1440;
    return n / 86400;
  }

  function parseDuration(s) {
    if (!s) return null;
    const m = String(s).trim().match(/^(\d+):(\d{2})(?::(\d{2}))?$/);
    if (!m) return null;
    return m[3] != null ? +m[1] * 3600 + +m[2] * 60 + +m[3] : +m[1] * 60 + +m[2];
  }

  function fmtClock(sec) {
    sec = Math.max(0, Math.round(sec || 0));
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    const mm = h ? String(m).padStart(2, '0') : String(m);
    return (h ? `${h}:` : '') + `${mm}:${String(s).padStart(2, '0')}`;
  }

  function fmtLength(sec) {
    if (!sec) return '';
    const h = Math.floor(sec / 3600), m = Math.round((sec % 3600) / 60);
    if (h) return m ? `${h}h ${m}m` : `${h}h`;
    return `${Math.max(1, m)}m`;
  }

  function fmtCount(n) {
    if (n == null) return '';
    if (n >= 1e9) return `${(n / 1e9).toFixed(n >= 1e10 ? 0 : 1).replace(/\.0$/, '')}B`;
    if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1).replace(/\.0$/, '')}M`;
    if (n >= 1e3) return `${(n / 1e3).toFixed(n >= 1e4 ? 0 : 1).replace(/\.0$/, '')}K`;
    return String(n);
  }

  function fmtAge(days) {
    if (days == null) return '';
    if (days < 1 / 24) return 'just now';
    if (days < 1) { const h = Math.round(days * 24); return `${h} hour${h === 1 ? '' : 's'} ago`; }
    if (days < 7) { const d = Math.round(days); return `${d} day${d === 1 ? '' : 's'} ago`; }
    if (days < 30) { const w = Math.round(days / 7); return `${w} week${w === 1 ? '' : 's'} ago`; }
    if (days < 365) { const mo = Math.round(days / 30); return `${mo} month${mo === 1 ? '' : 's'} ago`; }
    const y = Math.round(days / 365);
    return `${y} year${y === 1 ? '' : 's'} ago`;
  }

  // ---------- Tokenizer for the recommendation engine ----------
  const STOP = new Set((
    'a an the and or but if of to in on at by for with from as is are was were be been being it its this that these those ' +
    'i me my we our you your he she they them his her their what which who whom how why when where not no yes do does did ' +
    'so than too very can will just about into over after before more most new official video videos full episode ep part ' +
    'vs ft feat featuring hd 4k 1080p 720p lyric lyrics audio visualizer clip trailer teaser shorts short best top ever ' +
    'here there all any some every one two three first last day days week year years today now get got make made making ' +
    'really actually thing things way ways time times out off up down back again still even only also should could would ' +
    'let lets let\'s don\'t i\'m it\'s you\'re we\'re ive i\'ve youre im dont cant won\'t reaction review reviews watch ' +
    'live stream streaming podcast highlights highlight vlog ft. vol volume season que les des une los las del por para con'
  ).split(/\s+/));

  // Unigrams + bigrams. Bigrams never span separators like "|", "-", "(" or "#".
  function tokenize(str) {
    if (!str) return [];
    const segments = String(str)
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .split(/[|()[\]{}#:;,.!?/\\"“”–—]+|\s-\s/);
    const out = new Set();
    for (const seg of segments) {
      const words = seg.match(/[\p{L}\p{N}]+(?:'[\p{L}]+)?/gu) || [];
      let prev = null;
      for (const w of words) {
        if (w.length >= 3 && !STOP.has(w) && !/^\d+$/.test(w)) {
          out.add(w);
          if (prev) out.add(`${prev} ${w}`);
          prev = w;
        } else {
          prev = null;
        }
      }
    }
    return [...out];
  }

  // ---------- DOM ----------
  const SVGNS = 'http://www.w3.org/2000/svg';

  function h(tag, props, ...children) {
    const el = document.createElement(tag);
    applyProps(el, props);
    appendChildren(el, children);
    return el;
  }

  function applyProps(el, props) {
    if (!props) return;
    for (const k in props) {
      const v = props[k];
      if (v == null || v === false) continue;
      if (k === 'class') el.setAttribute('class', v);
      else if (k === 'style' && typeof v === 'object') {
        for (const sk in v) {
          if (v[sk] == null) continue;
          if (sk.startsWith('--')) el.style.setProperty(sk, v[sk]); // custom properties need setProperty
          else el.style[sk] = v[sk];
        }
      }
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'text') el.textContent = v;
      else if (k in el && typeof v !== 'string') el[k] = v;
      else el.setAttribute(k, v === true ? '' : String(v));
    }
  }

  function appendChildren(el, children) {
    for (const c of children.flat(Infinity)) {
      if (c == null || c === false || c === true) continue;
      el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
  }

  // Material-style icon paths (24x24)
  const ICONS = {
    play: 'M8 5.14v13.72a1 1 0 0 0 1.52.85l10.9-6.86a1 1 0 0 0 0-1.7L9.52 4.29A1 1 0 0 0 8 5.14z',
    plus: 'M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z',
    check: 'M9 16.17 4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z',
    up: 'M1 21h4V9H1v12zm22-11c0-1.1-.9-2-2-2h-6.31l.95-4.57.03-.32c0-.41-.17-.79-.44-1.06L14.17 1 7.59 7.59C7.22 7.95 7 8.45 7 9v10c0 1.1.9 2 2 2h9c.83 0 1.54-.5 1.84-1.22l3.02-7.05c.09-.23.14-.47.14-.73v-2z',
    down: 'M15 3H6c-.83 0-1.54.5-1.84 1.22l-3.02 7.05c-.09.23-.14.47-.14.73v2c0 1.1.9 2 2 2h6.31l-.95 4.57-.03.32c0 .41.17.79.44 1.06L9.83 23l6.59-6.59c.36-.36.58-.86.58-1.41V5c0-1.1-.9-2-2-2zm4 0v12h4V3h-4z',
    more: 'M16.59 8.59 12 13.17 7.41 8.59 6 10l6 6 6-6z',
    left: 'M15.41 7.41 14 6l-6 6 6 6 1.41-1.41L10.83 12z',
    right: 'M10 6 8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z',
    search: 'M15.5 14h-.79l-.28-.27A6.47 6.47 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z',
    close: 'M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z',
    info: 'M11 7h2v2h-2zm0 4h2v6h-2zm1-9C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 18c-4.41 0-8-3.59-8-8s3.59-8 8-8 8 3.59 8 8-3.59 8-8 8z',
    vol: 'M3 9v6h4l5 5V4L7 9H3zm13.5 3A4.5 4.5 0 0 0 14 7.97v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z',
    mute: 'M16.5 12A4.5 4.5 0 0 0 14 7.97v2.21l2.45 2.45c.03-.2.05-.41.05-.63zm2.5 0c0 .94-.2 1.82-.54 2.64l1.51 1.51A8.8 8.8 0 0 0 21 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71zM4.27 3 3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06a8.99 8.99 0 0 0 3.69-1.81L19.73 21 21 19.73l-9-9L4.27 3zM12 4 9.91 6.09 12 8.18V4z',
    back: 'M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z',
    refresh: 'M17.65 6.35A7.96 7.96 0 0 0 12 4a8 8 0 1 0 7.73 10h-2.08A6 6 0 1 1 12 6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z',
    caret: 'M7 10l5 5 5-5z',
    spark: 'M12 2l2.4 6.9H22l-6 4.6 2.3 7.1L12 16.2l-6.3 4.4L8 13.5 2 8.9h7.6z',
    open: 'M19 19H5V5h7V3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14c1.1 0 2-.9 2-2v-7h-2v7zM14 3v2h3.59l-9.83 9.83 1.41 1.41L19 6.41V10h2V3h-7z',
    pause: 'M6 4.5h4.2v15H6zm7.8 0H18v15h-4.2z',
    next: 'M5 5.5v13l9.4-6.5zM16.2 5.5H19v13h-2.8z',
    episodes: 'M3 6h13v2.2H3zm0 4.9h13v2.2H3zm0 4.9h8.5V18H3zm11 0V22l5.4-3.1z',
    cc: 'M20 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2zM4 12h4v2H4v-2zm10 6H4v-2h10v2zm6 0h-4v-2h4v2zm0-4H10v-2h10v2z',
    speed: 'M20.38 8.57l-1.23 1.85a8 8 0 0 1-.22 7.58H5.07A8 8 0 0 1 15.58 6.85l1.85-1.23A10 10 0 0 0 3.35 19a2 2 0 0 0 1.72 1h13.85a2 2 0 0 0 1.74-1 10 10 0 0 0-.27-10.44zm-9.79 6.84a2 2 0 0 0 2.83 0l5.66-8.49-8.49 5.66a2 2 0 0 0 0 2.83z',
    fs: 'M7 14H5v5h5v-2H7v-3zm-2-4h2V7h3V5H5v5zm12 7h-3v2h5v-5h-2v3zM14 5v2h3v3h2V5h-5z',
    fsExit: 'M5 16h3v3h2v-5H5v2zm3-8H5v2h5V5H8v3zm6 11h2v-3h3v-2h-5v5zm2-11V5h-2v5h5V8h-3z',
    volLow: 'M18.5 12A4.5 4.5 0 0 0 16 7.97v8.05c1.48-.73 2.5-2.25 2.5-4.02zM5 9v6h4l5 5V4L9 9H5z',
    replay: 'M12 5V1L7 6l5 5V7c3.31 0 6 2.69 6 6s-2.69 6-6 6-6-2.69-6-6H4c0 4.42 3.58 8 8 8s8-3.58 8-8-3.58-8-8-8z',
    forward: 'M12 5V1l5 5-5 5V7c-3.31 0-6 2.69-6 6s2.69 6 6 6 6-2.69 6-6h2c0 4.42-3.58 8-8 8s-8-3.58-8-8 3.58-8 8-8z',
    forward2: 'M4 18l8.5-6L4 6v12zm9-12v12l8.5-6L13 6z',
    shuffle: 'M10.59 9.17 5.41 4 4 5.41l5.17 5.17 1.42-1.41zM14.5 4l2.04 2.04L4 18.59 5.41 20 17.96 7.46 20 9.5V4h-5.5zm.33 9.41-1.41 1.41 3.13 3.13L14.5 20H20v-5.5l-2.04 2.04-3.13-3.13z',
    music: 'M12 3v10.55A4 4 0 1 0 14 17V7h4V3h-6z',
    cinema: 'M21 3H3a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h18a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2zm0 16H3V5h18v14zM9.5 8.5v7l6-3.5z',
    watched: 'M18 7l-1.41-1.41-6.34 6.34 1.41 1.41L18 7zm4.24-1.41L11.66 16.17 7.48 12l-1.41 1.41L11.66 19l12-12-1.42-1.41zM.41 13.41 6 19l1.41-1.41L1.83 12 .41 13.41z',
    hide: 'M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zM4 12c0-4.42 3.58-8 8-8 1.85 0 3.55.63 4.9 1.69L5.69 16.9A7.9 7.9 0 0 1 4 12zm8 8c-1.85 0-3.55-.63-4.9-1.69L18.31 7.1A7.9 7.9 0 0 1 20 12c0 4.42-3.58 8-8 8z',
    history: 'M13 3a9 9 0 0 0-9 9H1l3.89 3.89.07.14L9 12H6c0-3.87 3.13-7 7-7s7 3.13 7 7-3.13 7-7 7c-1.93 0-3.68-.79-4.94-2.06l-1.42 1.42A8.95 8.95 0 0 0 13 21a9 9 0 0 0 0-18zm-1 5v5l4.28 2.54.72-1.21-3.5-2.08V8H12z',
    people: 'M16 11c1.66 0 2.99-1.34 2.99-3S17.66 5 16 5c-1.66 0-3 1.34-3 3s1.34 3 3 3zm-8 0c1.66 0 2.99-1.34 2.99-3S9.66 5 8 5C6.34 5 5 6.34 5 8s1.34 3 3 3zm0 2c-2.33 0-7 1.17-7 3.5V19h14v-2.5c0-2.33-4.67-3.5-7-3.5zm8 0c-.29 0-.62.02-.97.05 1.16.84 1.97 1.97 1.97 3.45V19h6v-2.5c0-2.33-4.67-3.5-7-3.5z',
    add: 'M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm5 11h-4v4h-2v-4H7v-2h4V7h2v4h4v2z',
    headphones: 'M12 3a9 9 0 0 0-9 9v7c0 1.1.9 2 2 2h4v-8H5v-1a7 7 0 0 1 14 0v1h-4v8h4c1.1 0 2-.9 2-2v-7a9 9 0 0 0-9-9z',
    heart: 'M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z',
  };

  YF.ICON_PATHS = ICONS;
  function icon(name, cls) {
    const svg = document.createElementNS(SVGNS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('class', `yf-ic${cls ? ` ${cls}` : ''}`);
    const p = document.createElementNS(SVGNS, 'path');
    p.setAttribute('d', ICONS[name] || '');
    p.setAttribute('fill', 'currentColor');
    svg.appendChild(p);
    return svg;
  }

  // Circular arrow with a "10" inside, for the ±10s buttons.
  function seekIcon(dir) {
    const svg = icon(dir < 0 ? 'replay' : 'forward', 'yf-seek-ic');
    const t = document.createElementNS(SVGNS, 'text');
    t.setAttribute('x', '12');
    t.setAttribute('y', '15.7');
    t.setAttribute('text-anchor', 'middle');
    t.setAttribute('font-size', '6.6');
    t.setAttribute('font-weight', '800');
    t.setAttribute('font-family', 'Helvetica Neue, Arial, sans-serif');
    t.setAttribute('fill', 'currentColor');
    t.textContent = '10';
    svg.appendChild(t);
    return svg;
  }

  // ---------- misc ----------
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

  function debounce(fn, ms) {
    let t;
    return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
  }

  function dedupe(items) {
    const seen = new Set();
    return items.filter((v) => v && v.id && !seen.has(v.id) && seen.add(v.id));
  }

  // Run async tasks with a concurrency cap; failures resolve to `fallback`.
  async function pool(tasks, limit = 4, fallback = null) {
    const out = new Array(tasks.length);
    let i = 0;
    async function worker() {
      while (i < tasks.length) {
        const k = i++;
        try { out[k] = await tasks[k](); } catch (e) { out[k] = fallback; YF.log('task failed', e); }
      }
    }
    await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, worker));
    return out;
  }

  function thumbFor(id, quality = 'hq720') {
    return `https://i.ytimg.com/vi/${id}/${quality}.jpg`;
  }

  // Extension asset URL (falls back to a site-relative path in the dev harness).
  function asset(path) {
    try { if (chrome && chrome.runtime && chrome.runtime.getURL) return chrome.runtime.getURL(path); } catch {}
    return `/${path}`;
  }
  function logo(cls) {
    return h('img', { class: cls || 'yf-wordmark', src: asset('src/brand/wordmark.svg'), alt: 'Youflix', draggable: 'false' });
  }
  function brandY(cls) {
    return h('img', { class: cls || 'yf-brand-y', src: asset('src/brand/y.svg'), alt: '', draggable: 'false' });
  }

  function titleCase(s) {
    return String(s).replace(/\b\p{L}/gu, (c) => c.toUpperCase());
  }

  YF.log = (...a) => { if (YF.DEBUG) console.log('[youflix]', ...a); };
  YF.util = {
    txt, parseCount, parseAgeDays, parseDuration, fmtClock, fmtLength, fmtCount, fmtAge,
    tokenize, STOP, h, icon, seekIcon, sleep, clamp, debounce, dedupe, pool, thumbFor, titleCase, asset, logo, brandY, ICON_PATHS: ICONS,
  };
})();

// Youflix bridge — runs in YouTube's MAIN world.
//
// Content scripts live in an isolated world and can't see `window.ytcfg` or the
// player object. This bridge exposes a tiny, read-only RPC over postMessage:
//   innertube  -> POST /youtubei/v1/{browse|next|search|guide|account/accounts_list} as the signed-in user
//   rate       -> like / dislike / clear a video (the only write: one videoId, nothing else)
//   navigate   -> YouTube's own SPA navigation (falls back to a normal page load)
//   playerInfo -> metadata about the video in the main player
(() => {
  if (window.__youflixBridge) return;
  window.__youflixBridge = true;

  const ORIGIN = location.origin;
  const READ_ONLY_ENDPOINTS = new Set(['browse', 'next', 'search', 'guide', 'account/accounts_list']);
  // The one account write we allow: your rating of a single video.
  const RATE_ENDPOINTS = { like: 'like/like', dislike: 'like/dislike', none: 'like/removelike' };
  // Alternate InnerTube clients the content script may ask for (same backend, same origin).
  const CLIENTS = {
    WEB_REMIX: { name: 'WEB_REMIX', id: 67, version: '1.20251110.01.00' }, // YouTube Music
  };

  const cfg = () => window.ytcfg && typeof window.ytcfg.get === 'function' ? window.ytcfg : null;

  function waitForConfig(timeout = 15000) {
    return new Promise((resolve, reject) => {
      const t0 = Date.now();
      (function poll() {
        const c = cfg();
        if (c && c.get('INNERTUBE_CONTEXT')) return resolve(c);
        if (Date.now() - t0 > timeout) return reject(new Error('YouTube config not ready'));
        setTimeout(poll, 100);
      })();
    });
  }

  function readCookie(name) {
    const parts = document.cookie.split('; ');
    for (const p of parts) {
      const i = p.indexOf('=');
      if (i > 0 && p.slice(0, i) === name) return decodeURIComponent(p.slice(i + 1));
    }
    return null;
  }

  async function sha1Hex(s) {
    const buf = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(s));
    return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
  }

  // Same scheme YouTube's web client uses to authorise InnerTube calls.
  async function authorizationHeader() {
    const ts = Math.floor(Date.now() / 1000);
    const out = [];
    const sapisid = readCookie('SAPISID') || readCookie('__Secure-3PAPISID');
    if (sapisid) out.push(`SAPISIDHASH ${ts}_${await sha1Hex(`${ts} ${sapisid} ${ORIGIN}`)}`);
    const p1 = readCookie('__Secure-1PAPISID');
    if (p1) out.push(`SAPISID1PHASH ${ts}_${await sha1Hex(`${ts} ${p1} ${ORIGIN}`)}`);
    const p3 = readCookie('__Secure-3PAPISID');
    if (p3) out.push(`SAPISID3PHASH ${ts}_${await sha1Hex(`${ts} ${p3} ${ORIGIN}`)}`);
    return out.join(' ');
  }

  async function innertube(endpoint, body, clientName, anon, write = false) {
    if (!READ_ONLY_ENDPOINTS.has(endpoint) && !write) throw new Error(`endpoint not allowed: ${endpoint}`);
    const c = await waitForConfig();
    let context = JSON.parse(JSON.stringify(c.get('INNERTUBE_CONTEXT')));
    const alt = clientName ? CLIENTS[clientName] : null;
    if (clientName && !alt) throw new Error(`client not allowed: ${clientName}`);
    const key = c.get('INNERTUBE_API_KEY');
    const headers = {
      'Content-Type': 'application/json',
      'X-Youtube-Client-Name': String(c.get('INNERTUBE_CONTEXT_CLIENT_NAME') || 1),
      'X-Youtube-Client-Version': c.get('INNERTUBE_CLIENT_VERSION') || context.client.clientVersion,
      'X-Origin': ORIGIN,
      'X-Goog-AuthUser': String(c.get('SESSION_INDEX') ?? 0),
    };
    if (context.client && context.client.visitorData) headers['X-Goog-Visitor-Id'] = context.client.visitorData;
    if (alt) {
      const base = context.client || {};
      context = {
        client: { clientName: alt.name, clientVersion: alt.version, hl: base.hl, gl: base.gl, visitorData: base.visitorData },
        user: context.user || {},
      };
      headers['X-Youtube-Client-Name'] = String(alt.id);
      headers['X-Youtube-Client-Version'] = alt.version;
    }
    if (!anon) {
      const delegated = c.get('DELEGATED_SESSION_ID');
      if (delegated) headers['X-Goog-PageId'] = delegated; // brand accounts
      const auth = await authorizationHeader();
      if (auth) headers.Authorization = auth;
    }

    const { context: _ignored, ...rest } = body || {};
    const url = `/youtubei/v1/${endpoint}?prettyPrint=false${key ? `&key=${encodeURIComponent(key)}` : ''}`;
    const res = await fetch(url, {
      method: 'POST',
      headers,
      credentials: anon ? 'omit' : 'include',
      body: JSON.stringify({ context, ...rest }),
    });
    if (!res.ok) throw new Error(`YouTube ${endpoint} failed (${res.status})`);
    return res.text();
  }

  function endpointFor(u) {
    const path = u.pathname;
    if (path === '/watch') {
      const videoId = u.searchParams.get('v');
      const t = parseInt(u.searchParams.get('t'), 10) || 0;
      const list = u.searchParams.get('list');
      const index = parseInt(u.searchParams.get('index'), 10); // 1-based in URLs, 0-based in endpoints
      const watchEndpoint = { videoId };
      if (t) watchEndpoint.startTimeSeconds = t;
      if (list) watchEndpoint.playlistId = list;
      if (list && index > 0) watchEndpoint.index = index - 1;
      return {
        commandMetadata: { webCommandMetadata: { url: path + u.search, webPageType: 'WEB_PAGE_TYPE_WATCH', rootVe: 3832 } },
        watchEndpoint,
      };
    }
    if (path === '/' || path === '/feed/subscriptions') {
      const browseId = path === '/' ? 'FEwhat_to_watch' : 'FEsubscriptions';
      return {
        commandMetadata: { webCommandMetadata: { url: path, webPageType: 'WEB_PAGE_TYPE_BROWSE', rootVe: path === '/' ? 3854 : 96368, apiUrl: '/youtubei/v1/browse' } },
        browseEndpoint: { browseId },
      };
    }
    const ch = path.match(/^\/channel\/(UC[\w-]{22})/);
    if (ch) {
      return {
        commandMetadata: { webCommandMetadata: { url: path, webPageType: 'WEB_PAGE_TYPE_CHANNEL', rootVe: 3611, apiUrl: '/youtubei/v1/browse' } },
        browseEndpoint: { browseId: ch[1] },
      };
    }
    return null;
  }

  function navigate(url) {
    const u = new URL(url, ORIGIN);
    if (u.origin !== ORIGIN) throw new Error('cross-origin navigation refused');
    const app = document.querySelector('ytd-app');
    const endpoint = endpointFor(u);
    if (!app || !endpoint) {
      location.assign(u.href);
      return;
    }
    let started = false;
    const onStart = () => { started = true; };
    window.addEventListener('yt-navigate-start', onStart, { once: true, capture: true });
    const before = location.href;
    app.dispatchEvent(new CustomEvent('yt-navigate', { bubbles: true, composed: true, detail: { endpoint } }));
    // If YouTube's router didn't pick it up, do a regular page load.
    setTimeout(() => {
      window.removeEventListener('yt-navigate-start', onStart, { capture: true });
      if (!started && location.href === before) location.assign(u.href);
    }, 450);
  }

  function playerInfo() {
    const p = document.getElementById('movie_player');
    if (!p || typeof p.getPlayerResponse !== 'function') return null;
    const pr = p.getPlayerResponse();
    const vd = (pr && pr.videoDetails) || {};
    if (!vd.videoId) return null;
    const thumbs = (vd.thumbnail && vd.thumbnail.thumbnails) || [];
    const sb = pr.storyboards && pr.storyboards.playerStoryboardSpecRenderer;
    const micro = pr.microformat && pr.microformat.playerMicroformatRenderer;
    return {
      videoId: vd.videoId,
      title: vd.title || '',
      author: vd.author || '',
      channelId: vd.channelId || '',
      lengthSeconds: Number(vd.lengthSeconds) || 0,
      keywords: (vd.keywords || []).slice(0, 20),
      isLive: !!vd.isLive,
      thumb: thumbs.length ? thumbs[thumbs.length - 1].url : '',
      description: String(vd.shortDescription || '').slice(0, 1200),
      views: Number(vd.viewCount) || null,
      published: (micro && (micro.publishDate || micro.uploadDate)) || '',
      storyboard: (sb && sb.spec) || '',
      ad: !!(p.classList && p.classList.contains('ad-showing')),
    };
  }

  // Player controls the cinema overlay may call (no writes to the account).
  const PLAYER_FNS = new Set(['playVideo', 'pauseVideo', 'seekTo', 'setVolume', 'mute', 'unMute', 'setPlaybackRate', 'nextVideo', 'playVideoAt',
    'getAvailableQualityLevels', 'getPlaybackQuality', 'setPlaybackQualityRange']);
  function playerCmd(fn, args) {
    if (!PLAYER_FNS.has(fn)) throw new Error(`player fn not allowed: ${fn}`);
    const p = document.getElementById('movie_player');
    if (!p || typeof p[fn] !== 'function') return null;
    const out = p[fn](...(Array.isArray(args) ? args : []));
    return out === undefined ? true : out;
  }

  // Private channel: the extension's content script hands us a MessagePort at
  // document_start, before any of the page's own scripts run. We accept only the
  // first one and ignore window messages afterwards, so page scripts can neither
  // drive this bridge (which signs requests as you) nor forge its replies.
  let port = null;
  async function handle({ id, op, args = {} } = {}) {
    let reply;
    try {
      let data;
      if (op === 'innertube') data = await innertube(args.endpoint, args.body, args.client, args.anon);
      else if (op === 'config') {
        const c = await waitForConfig();
        const client = (c.get('INNERTUBE_CONTEXT') || {}).client || {};
        const loggedIn = !!c.get('LOGGED_IN');
        // Which account/channel this page is signed in as: Youflix keeps each
        // profile's data apart. Only an opaque id, hashed before it's stored.
        data = {
          gl: client.gl || '', hl: client.hl || '', loggedIn,
          datasyncId: loggedIn ? String(c.get('DATASYNC_ID') || '') : '',
          sessionIndex: loggedIn ? c.get('SESSION_INDEX') ?? null : null,
          delegatedId: loggedIn ? String(c.get('DELEGATED_SESSION_ID') || '') : '',
        };
      }
      else if (op === 'rate') {
        const ep = RATE_ENDPOINTS[args.status];
        const videoId = String(args.videoId || '');
        if (!ep || !/^[\w-]{11}$/.test(videoId)) throw new Error('bad rating');
        const c = await waitForConfig();
        if (!c.get('LOGGED_IN')) throw new Error('signed out');
        await innertube(ep, { target: { videoId } }, null, false, true);
        data = true;
      }
      else if (op === 'navigate') { navigate(args.url); data = true; }
      else if (op === 'playerInfo') data = playerInfo();
      else if (op === 'player') data = playerCmd(args.fn, args.args);
      else if (op === 'resize') { window.dispatchEvent(new Event('resize')); data = true; }
      else throw new Error(`unknown op ${op}`);
      reply = { id, ok: true, data };
    } catch (err) {
      reply = { id, ok: false, error: String((err && err.message) || err) };
    }
    port.postMessage(reply);
  }
  function onHello(e) {
    if (port || e.source !== window || !e.data || e.data.__yf !== 'hello' || !e.ports || !e.ports[0]) return;
    port = e.ports[0];
    window.removeEventListener('message', onHello);
    port.onmessage = (ev) => handle(ev.data);
    port.postMessage({ ack: true });
  }
  window.addEventListener('message', onHello);
})();

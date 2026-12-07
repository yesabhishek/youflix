// Data layer: talks to the MAIN-world bridge and normalises YouTube's many
// renderer formats into one flat video shape:
//   { id, title, channel, channelId, avatar, thumb, anim, duration, views,
//     ageDays, live, progress, desc }
(() => {
  const YF = window.YF;
  const U = YF.util;

  // ---------------- bridge RPC ----------------
  // We hand the MAIN-world bridge a private MessagePort at document_start (before
  // page scripts run); all traffic goes over it, never over window.postMessage.
  let seq = 0;
  const pending = new Map();
  let port = null;
  let portReady = null;

  function connect() {
    if (portReady) return portReady;
    portReady = new Promise((resolve) => {
      let tries = 0;
      (function hello() {
        if (port) return;
        const ch = new MessageChannel();
        ch.port1.onmessage = (e) => {
          const d = e.data || {};
          if (d.ack) { if (!port) { port = ch.port1; resolve(port); } return; }
          const p = pending.get(d.id);
          if (!p) return;
          pending.delete(d.id);
          clearTimeout(p.timer);
          if (d.ok) p.resolve(d.data);
          else p.reject(new Error(d.error || 'bridge error'));
        };
        window.postMessage({ __yf: 'hello' }, location.origin, [ch.port2]);
        if (++tries < 200) setTimeout(hello, 50); // until the bridge acknowledges
      })();
    });
    return portReady;
  }
  connect();

  function bridge(op, args, timeout = 25000) {
    return new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => {
        if (pending.delete(id)) reject(new Error(`bridge timeout (${op})`));
      }, timeout);
      pending.set(id, { resolve, reject, timer });
      connect().then((p) => p.postMessage({ id, op, args }));
    });
  }

  async function call(endpoint, body) {
    const text = await bridge('innertube', { endpoint, body });
    return JSON.parse(text);
  }

  // ---------------- generic extraction ----------------
  const VIDEO_RENDERERS = new Set([
    'videoRenderer', 'gridVideoRenderer', 'compactVideoRenderer', 'playlistVideoRenderer',
    'videoWithContextRenderer', 'videoCardRenderer',
  ]);
  // Subtrees we never descend into: Shorts, ads, posts, chip bars, chrome.
  const SKIP = new Set([
    'reelShelfRenderer', 'reelItemRenderer', 'shortsLockupViewModel', 'reelPlayerOverlayRenderer',
    'adSlotRenderer', 'promotedSparklesWebRenderer', 'searchPyvRenderer', 'promotedVideoRenderer',
    'backstagePostThreadRenderer', 'backstagePostRenderer', 'postRenderer', 'sharedPostRenderer',
    'feedFilterChipBarRenderer', 'chipCloudRenderer', 'topbar', 'responseContext', 'frameworkUpdates',
    'playerOverlays', 'endScreenVideoRenderer', 'movingThumbnailRenderer', 'menu', 'menuButton',
    'engagementPanels', 'onResponseReceivedEndpoints', 'header', 'microformat',
  ]);

  function extract(json) {
    const items = [];
    const conts = [];
    walk(json, items, conts, 0);
    return { items: U.dedupe(items), continuation: conts.length ? conts[conts.length - 1] : null };
  }

  function walk(node, items, conts, depth) {
    if (!node || typeof node !== 'object' || depth > 60) return;
    if (Array.isArray(node)) {
      for (const n of node) walk(n, items, conts, depth + 1);
      return;
    }
    for (const k in node) {
      if (SKIP.has(k)) continue;
      const val = node[k];
      if (!val || typeof val !== 'object') continue;
      if (VIDEO_RENDERERS.has(k)) {
        const v = parseRenderer(val);
        if (v) items.push(v);
        continue;
      }
      if (k === 'lockupViewModel') {
        const v = parseLockup(val);
        if (v) items.push(v);
        continue;
      }
      if (k === 'continuationItemRenderer') {
        const tok = val.continuationEndpoint && val.continuationEndpoint.continuationCommand
          && val.continuationEndpoint.continuationCommand.token;
        if (tok) conts.push(tok);
        continue;
      }
      walk(val, items, conts, depth + 1);
    }
  }

  // Bounded depth-first search for the first value matching `pred(key, value)`.
  function deepFind(node, pred, depth = 0) {
    if (!node || typeof node !== 'object' || depth > 14) return undefined;
    if (Array.isArray(node)) {
      for (const n of node) {
        const r = deepFind(n, pred, depth + 1);
        if (r !== undefined) return r;
      }
      return undefined;
    }
    for (const k in node) {
      if (pred(k, node[k])) return node[k];
      const r = deepFind(node[k], pred, depth + 1);
      if (r !== undefined) return r;
    }
    return undefined;
  }

  const isChannelId = (s) => typeof s === 'string' && /^UC[\w-]{22}$/.test(s);

  function bestThumb(list) {
    if (!Array.isArray(list) || !list.length) return null;
    let best = list[0];
    for (const t of list) if ((t.width || 0) > (best.width || 0)) best = t;
    let url = best.url || '';
    if (url.startsWith('//')) url = `https:${url}`;
    return url || null;
  }

  function finish(v) {
    if (!v.id || !v.title) return null;
    if (v.upcoming) return null;
    if (v.short) return null;
    if (!v.live && v.duration != null && v.duration > 0 && v.duration <= 60 && YF.store.settings().hideShortVideos) return null;
    delete v.short;
    delete v.upcoming;
    if (!v.thumb) v.thumb = U.thumbFor(v.id, 'hqdefault');
    return v;
  }

  // ----- classic renderers (search, hubs, history, playlists) -----
  function parseRenderer(r) {
    const id = r.videoId;
    if (!id) return null;
    const nav = r.navigationEndpoint || {};
    const navUrl = (nav.commandMetadata && nav.commandMetadata.webCommandMetadata && nav.commandMetadata.webCommandMetadata.url) || '';
    const v = {
      id,
      title: U.txt(r.title) || U.txt(r.headline),
      channel: '',
      channelId: null,
      avatar: null,
      thumb: bestThumb(r.thumbnail && r.thumbnail.thumbnails),
      anim: null,
      duration: null,
      views: null,
      ageDays: null,
      live: false,
      progress: null,
      desc: '',
      short: !!nav.reelWatchEndpoint || navUrl.startsWith('/shorts/'),
      upcoming: !!r.upcomingEventData,
    };

    const owner = r.longBylineText || r.ownerText || r.shortBylineText || r.bylineText;
    v.channel = U.txt(owner);
    const run = owner && owner.runs && owner.runs.find((x) => x.navigationEndpoint && x.navigationEndpoint.browseEndpoint);
    if (run) v.channelId = run.navigationEndpoint.browseEndpoint.browseId;
    if (!isChannelId(v.channelId)) v.channelId = null;

    let durText = U.txt(r.lengthText);
    for (const o of r.thumbnailOverlays || []) {
      const ts = o.thumbnailOverlayTimeStatusRenderer;
      if (ts) {
        if (ts.style === 'SHORTS') v.short = true;
        if (ts.style === 'LIVE') v.live = true;
        if (ts.style === 'UPCOMING') v.upcoming = true;
        if (!durText) durText = U.txt(ts.text);
      }
      const rp = o.thumbnailOverlayResumePlaybackRenderer;
      if (rp && rp.percentDurationWatched != null) v.progress = rp.percentDurationWatched / 100;
    }
    for (const b of r.badges || []) {
      const st = (b.metadataBadgeRenderer && b.metadataBadgeRenderer.style) || '';
      if (/LIVE_NOW/.test(st)) v.live = true;
    }
    v.duration = r.lengthSeconds ? Number(r.lengthSeconds) : U.parseDuration(durText);

    let viewsText = U.txt(r.viewCountText) || U.txt(r.shortViewCountText);
    let ageText = U.txt(r.publishedTimeText);
    // playlistVideoRenderer: "1.2M views • 3 years ago"; videoCardRenderer: "86M views · 1 month ago"
    const info = U.txt(r.videoInfo) || U.txt(r.metadataText);
    if (info && (!viewsText || !ageText)) {
      const parts = info.split(/\s*[•·]\s*/);
      for (const p of parts) {
        if (!viewsText && /view|watching/i.test(p)) viewsText = p;
        else if (!ageText && /ago|streamed|premiered/i.test(p)) ageText = p;
      }
    }
    if (/watching/i.test(viewsText)) v.live = true;
    v.views = U.parseCount(viewsText);
    v.ageDays = U.parseAgeDays(ageText);

    const snip = r.descriptionSnippet || (r.detailedMetadataSnippets && r.detailedMetadataSnippets[0] && r.detailedMetadataSnippets[0].snippetText);
    v.desc = U.txt(snip);

    const ct = r.channelThumbnailSupportedRenderers && r.channelThumbnailSupportedRenderers.channelThumbnailWithLinkRenderer;
    v.avatar = bestThumb((ct && ct.thumbnail && ct.thumbnail.thumbnails) || (r.channelThumbnail && r.channelThumbnail.thumbnails));
    const mt = r.richThumbnail && r.richThumbnail.movingThumbnailRenderer;
    v.anim = bestThumb(mt && mt.movingThumbnailDetails && mt.movingThumbnailDetails.thumbnails);
    return finish(v);
  }

  // ----- lockupViewModel (home, subscriptions, related, channel pages) -----
  function parseLockup(l) {
    const type = l.contentType || '';
    if (type && type !== 'LOCKUP_CONTENT_TYPE_VIDEO') return null;
    const id = l.contentId;
    if (!id) return null;

    const md = (l.metadata && l.metadata.lockupMetadataViewModel) || {};
    const ctx = l.rendererContext && l.rendererContext.commandContext && l.rendererContext.commandContext.onTap
      && l.rendererContext.commandContext.onTap.innertubeCommand;
    const tapUrl = (ctx && ctx.commandMetadata && ctx.commandMetadata.webCommandMetadata && ctx.commandMetadata.webCommandMetadata.url) || '';

    const v = {
      id,
      title: U.txt(md.title),
      channel: '',
      channelId: null,
      avatar: null,
      thumb: null,
      anim: null,
      duration: null,
      views: null,
      ageDays: null,
      live: false,
      progress: null,
      desc: '',
      short: tapUrl.startsWith('/shorts/') || !!(ctx && ctx.reelWatchEndpoint),
      upcoming: false,
    };

    const tvm = l.contentImage && l.contentImage.thumbnailViewModel;
    v.thumb = bestThumb(tvm && tvm.image && tvm.image.sources);

    // Overlays: duration/live badges, resume progress, animated preview.
    for (const o of (tvm && tvm.overlays) || []) {
      const badges = [];
      const bottom = o.thumbnailBottomOverlayViewModel;
      if (bottom) {
        (bottom.badges || []).forEach((b) => b.thumbnailBadgeViewModel && badges.push(b.thumbnailBadgeViewModel));
        const pb = bottom.progressBar && bottom.progressBar.thumbnailOverlayProgressBarViewModel;
        if (pb && pb.startPercent != null) v.progress = pb.startPercent / 100;
      }
      const legacy = o.thumbnailOverlayBadgeViewModel;
      if (legacy) (legacy.thumbnailBadges || []).forEach((b) => b.thumbnailBadgeViewModel && badges.push(b.thumbnailBadgeViewModel));
      const pb2 = o.thumbnailOverlayProgressBarViewModel;
      if (pb2 && pb2.startPercent != null) v.progress = pb2.startPercent / 100;
      const anim = o.animatedThumbnailOverlayViewModel;
      if (anim) v.anim = bestThumb(anim.thumbnail && anim.thumbnail.sources);
      for (const b of badges) {
        const t = (b.text || '').trim();
        const st = b.badgeStyle || '';
        if (/LIVE/.test(st) || /^live$/i.test(t)) v.live = true;
        else if (/SHORTS/.test(st) || /^shorts?$/i.test(t)) v.short = true;
        else if (/upcoming|premiere/i.test(t)) v.upcoming = true;
        else if (v.duration == null) v.duration = U.parseDuration(t);
      }
    }

    // Metadata rows. Newer payloads abbreviate ("1.8B", "17y ago") and keep the
    // full wording in accessibilityLabel, so check both and fall back to position.
    const rows = (md.metadata && md.metadata.contentMetadataViewModel && md.metadata.contentMetadataViewModel.metadataRows) || [];
    const parts = [];
    rows.forEach((row, ri) => (row.metadataParts || []).forEach((p) => {
      parts.push({ ri, text: U.txt(p.text), label: p.accessibilityLabel || '', icon: (p.leadingIcon && p.leadingIcon.name) || '' });
    }));
    let viewsText = '', ageText = '';
    const rest = [];
    for (const p of parts) {
      const both = `${p.text} ${p.label}`;
      if (!viewsText && (/\bviews?\b|watching/i.test(both) || /PLAY_ARROW/.test(p.icon))) viewsText = p.label || p.text;
      else if (!ageText && /\bago\b|streamed|premiered/i.test(both)) ageText = p.label || p.text;
      else if (/scheduled|premieres|upcoming/i.test(both)) v.upcoming = true;
      else rest.push(p);
    }
    const chPart = rest.find((p) => p.ri === 0) || null;
    if (chPart && rows.length > 1) v.channel = chPart.text.trim();
    if (/watching/i.test(viewsText)) v.live = true;
    v.views = U.parseCount(viewsText);
    v.ageDays = U.parseAgeDays(ageText);

    // Channel id + avatar
    const img = md.image || {};
    const avatarVm = deepFind(img, (k) => k === 'avatarViewModel');
    if (avatarVm && avatarVm.image) v.avatar = bestThumb(avatarVm.image.sources);
    const browse = deepFind(md, (k, val) => k === 'browseEndpoint' && val && isChannelId(val.browseId));
    if (browse) v.channelId = browse.browseId;

    return finish(v);
  }

  // ---------------- endpoints ----------------
  const PARAMS = {
    searchVideos: 'EgIQAQ%3D%3D',
    searchVideosThisMonth: 'EgQIBBAB',
    channelVideos: 'EgZ2aWRlb3PyBgQKAjoA',
  };

  async function browse(browseId, params) {
    const body = { browseId };
    if (params) body.params = params;
    return extract(await call('browse', body));
  }

  async function continueFeed(token, endpoint = 'browse') {
    return extract(await call(endpoint, { continuation: token }));
  }

  async function feed(browseId, pages = 1, params) {
    const first = await browse(browseId, params);
    let items = first.items;
    let cont = first.continuation;
    for (let i = 1; i < pages && cont; i++) {
      const next = await continueFeed(cont);
      items = items.concat(next.items);
      cont = next.continuation;
    }
    return { items: U.dedupe(items), continuation: cont };
  }

  // YouTube's search filter ("sp") is a tiny protobuf: field 1 = sort,
  // field 2 = filters { 1: upload date, 2: type (1 = video), 3: length }.
  // sort: 1 rating, 2 upload date, 3 views. date: 1 hour … 5 year. length: 1 <4m, 3 4–20m, 2 >20m.
  function searchParams({ sort = 0, date = 0, length = 0 } = {}) {
    const f = [];
    if (date) f.push(0x08, date);
    f.push(0x10, 0x01); // videos only (never Shorts shelves, channels or playlists)
    if (length) f.push(0x18, length);
    const bytes = [];
    if (sort) bytes.push(0x08, sort);
    bytes.push(0x12, f.length, ...f);
    return encodeURIComponent(btoa(String.fromCharCode(...bytes)));
  }

  async function search(query, params = PARAMS.searchVideos) {
    return extract(await call('search', { query, params }));
  }

  // Watch-next: related videos + description for the info modal.
  async function related(videoId) {
    const j = await call('next', { videoId });
    const results = j && j.contents && j.contents.twoColumnWatchNextResults;
    const secondary = results && results.secondaryResults;
    const { items, continuation } = extract(secondary || {});
    const descNode = deepFind(j, (k) => k === 'attributedDescriptionBodyText' || k === 'attributedDescription');
    const primary = deepFind(results, (k) => k === 'videoPrimaryInfoRenderer');
    const owner = deepFind(results, (k) => k === 'videoOwnerRenderer');
    // Your current rating on YouTube: LIKE | DISLIKE | INDIFFERENT.
    const likeEnt = deepFind(j.frameworkUpdates, (k) => k === 'likeStatusEntity');
    let likeStatus = likeEnt && likeEnt.likeStatus;
    if (!likeStatus) {
      const tb = deepFind(results, (k) => k === 'segmentedLikeDislikeButtonViewModel');
      const liked = tb && deepFind(tb.likeButtonViewModel, (k) => k === 'isToggled');
      const disliked = tb && deepFind(tb.dislikeButtonViewModel, (k) => k === 'isToggled');
      likeStatus = liked ? 'LIKE' : disliked ? 'DISLIKE' : tb ? 'INDIFFERENT' : null;
    }
    return {
      likeStatus: likeStatus || null,
      items: items.filter((v) => v.id !== videoId),
      continuation,
      description: (descNode && descNode.content) || '',
      dateText: primary ? U.txt(primary.dateText) : '',
      viewText: primary ? U.txt(primary.viewCount && primary.viewCount.videoViewCountRenderer && primary.viewCount.videoViewCountRenderer.viewCount) : '',
      channel: owner ? {
        name: U.txt(owner.title),
        id: owner.navigationEndpoint && owner.navigationEndpoint.browseEndpoint && owner.navigationEndpoint.browseEndpoint.browseId,
        avatar: bestThumb(owner.thumbnail && owner.thumbnail.thumbnails),
        subs: U.txt(owner.subscriberCountText),
      } : null,
    };
  }

  async function channel(channelId) {
    const j = await call('browse', { browseId: channelId, params: PARAMS.channelVideos });
    const meta = (j.metadata && j.metadata.channelMetadataRenderer) || {};
    const { items, continuation } = extract(j.contents || {});
    const info = {
      id: meta.externalId || channelId,
      name: meta.title || '',
      desc: meta.description || '',
      avatar: bestThumb(meta.avatar && meta.avatar.thumbnails),
      url: meta.vanityChannelUrl || `https://www.youtube.com/channel/${channelId}`,
    };
    items.forEach((v) => {
      if (!v.channel) v.channel = info.name;
      if (!v.channelId) v.channelId = info.id;
      if (!v.avatar) v.avatar = info.avatar;
    });
    return { info, items, continuation };
  }

  // Subscribed channels from the guide (falls back to FEchannels).
  async function subscriptions() {
    const out = [];
    const seen = new Set();
    try {
      const g = await call('guide', {});
      const section = deepFind(g, (k) => k === 'guideSubscriptionsSectionRenderer');
      (function collect(node, depth) {
        if (!node || typeof node !== 'object' || depth > 20) return;
        if (Array.isArray(node)) return node.forEach((n) => collect(n, depth + 1));
        for (const k in node) {
          const val = node[k];
          if (k === 'guideEntryRenderer') {
            const id = val.navigationEndpoint && val.navigationEndpoint.browseEndpoint && val.navigationEndpoint.browseEndpoint.browseId;
            if (isChannelId(id) && !seen.has(id)) {
              seen.add(id);
              out.push({
                id,
                name: U.txt(val.formattedTitle) || val.title || '',
                avatar: bestThumb(val.thumbnail && val.thumbnail.thumbnails),
                hasNew: val.presentationStyle === 'GUIDE_ENTRY_PRESENTATION_STYLE_NEW_CONTENT',
                live: !!(val.badges && val.badges.liveBroadcasting),
              });
            }
          } else collect(val, depth + 1);
        }
      })(section, 0);
    } catch (e) { YF.log('guide failed', e); }
    if (out.length) return out;
    try {
      const j = await call('browse', { browseId: 'FEchannels' });
      (function collect(node, depth) {
        if (!node || typeof node !== 'object' || depth > 40) return;
        if (Array.isArray(node)) return node.forEach((n) => collect(n, depth + 1));
        for (const k in node) {
          const val = node[k];
          if (k === 'channelRenderer' && isChannelId(val.channelId) && !seen.has(val.channelId)) {
            seen.add(val.channelId);
            out.push({ id: val.channelId, name: U.txt(val.title), avatar: bestThumb(val.thumbnail && val.thumbnail.thumbnails), hasNew: false, live: false });
          } else collect(val, depth + 1);
        }
      })(j, 0);
    } catch (e) { YF.log('FEchannels failed', e); }
    return out;
  }

  // Watch history, keeping YouTube's own day sections ("Today", "Yesterday", "Monday"...).
  async function historySections(token) {
    const j = await call('browse', token ? { continuation: token } : { browseId: 'FEhistory' });
    const sections = [];
    const conts = [];
    (function collect(node, depth) {
      if (!node || typeof node !== 'object' || depth > 40) return;
      if (Array.isArray(node)) return node.forEach((n) => collect(n, depth + 1));
      for (const k in node) {
        const val = node[k];
        if (!val || typeof val !== 'object') continue;
        if (k === 'itemSectionRenderer') {
          const hdr = val.header && (val.header.itemSectionHeaderRenderer || val.header.sectionHeaderViewModel);
          const title = (hdr && (U.txt(hdr.title) || U.txt(hdr.headline))) || '';
          const { items } = extract(val.contents || []);
          if (items.length) sections.push({ title, items });
        } else if (k === 'continuationItemRenderer') {
          const tok = deepFind(val, (kk) => kk === 'token');
          if (typeof tok === 'string') conts.push(tok);
        } else if (k !== 'frameworkUpdates' && k !== 'responseContext') collect(val, depth + 1);
      }
    })(j.contents || j.onResponseReceivedActions || j, 0);
    return { sections, continuation: conts.length ? conts[conts.length - 1] : null };
  }

  // Rate a video on your YouTube account: 'like' | 'dislike' | 'none'.
  const rate = (videoId, status) => bridge('rate', { videoId, status }, 10000);

  // Accounts you can switch to: your channels (brand accounts) and every Google
  // account signed in to this browser, as YouTube's own account switcher lists them.
  async function accounts() {
    const j = await call('account/accounts_list', {
      requestType: 'ACCOUNTS_LIST_REQUEST_TYPE_CHANNEL_SWITCHER',
      callCircumstance: 'SWITCHING_USERS_FULL',
    });
    const out = [];
    let email = '';
    (function collect(node, depth) {
      if (!node || typeof node !== 'object' || depth > 40) return;
      if (Array.isArray(node)) return node.forEach((n) => collect(n, depth + 1));
      for (const k in node) {
        const val = node[k];
        if (!val || typeof val !== 'object') continue;
        if (k === 'accountItemSectionHeaderRenderer' || k === 'googleAccountHeaderRenderer') {
          email = U.txt(val.title) || U.txt(val.email) || email;
        } else if (k === 'accountItem' || k === 'accountItemRenderer') {
          const tokens = deepFind(val.serviceEndpoint, (kk) => kk === 'supportedTokens') || [];
          const signin = tokens.map((t) => t.accountSigninToken && t.accountSigninToken.signinUrl).find(Boolean) || '';
          const pageId = tokens.map((t) => t.pageIdToken && t.pageIdToken.pageId).find(Boolean) || '';
          out.push({
            name: U.txt(val.accountName),
            handle: U.txt(val.channelHandle) || U.txt(val.accountByline),
            photo: bestThumb(val.accountPhoto && val.accountPhoto.thumbnails),
            selected: !!val.isSelected,
            disabled: !!val.isDisabled,
            hasChannel: !!val.hasChannel,
            email,
            pageId,
            signinUrl: signin,
          });
        } else collect(val, depth + 1);
      }
    })(j.actions || j, 0);
    return out.filter((a) => a.name);
  }

  // Category hubs stand in for the old Trending page.
  const HUBS = [
    { id: 'UC-9-kyTW8ZkZNDHQJ6FgpwQ', name: 'Music', words: ['music', 'song', 'songs', 'album', 'singer', 'rap', 'concert', 'guitar', 'piano', 'band', 'remix', 'cover'] },
    { id: 'UCOpNcN46UbXVtpKMrmU4Abg', name: 'Gaming', words: ['game', 'games', 'gaming', 'gameplay', 'minecraft', 'playthrough', 'speedrun', 'xbox', 'playstation', 'nintendo', 'esports', 'walkthrough'] },
    { id: 'UCYfdidRxbB8Qhf0Nx7ioOYw', name: 'News', words: ['news', 'politics', 'election', 'president', 'war', 'economy', 'breaking', 'report', 'interview', 'debate'] },
    { id: 'UCEgdi0XIXXZ-qJOFPf4JSKw', name: 'Sports', words: ['football', 'soccer', 'nba', 'nfl', 'cricket', 'tennis', 'f1', 'goal', 'match', 'basketball', 'ufc', 'boxing', 'golf'] },
    { id: 'UCtFRv9O2AHqOZjjynzrv-xg', name: 'Learning', words: ['learn', 'tutorial', 'science', 'history', 'math', 'physics', 'explained', 'course', 'lecture', 'coding', 'programming', 'engineering', 'documentary'] },
  ];

  async function hub(h) {
    const j = await call('browse', { browseId: h.id });
    const shelves = [];
    (function collect(node, depth) {
      if (!node || typeof node !== 'object' || depth > 40) return;
      if (Array.isArray(node)) return node.forEach((n) => collect(n, depth + 1));
      for (const k in node) {
        if (SKIP.has(k)) continue;
        const val = node[k];
        if (k === 'richShelfRenderer' || k === 'shelfRenderer' || k === 'horizontalCardListRenderer') {
          const hdr = val.header && (val.header.richListHeaderRenderer || val.header.shelfHeaderRenderer);
          const title = U.txt(val.title) || (hdr && U.txt(hdr.title)) || '';
          const { items } = extract(val.contents || val.cards || val.content || {});
          if (items.length >= 4) shelves.push({ title, items });
        } else if (val && typeof val === 'object') collect(val, depth + 1);
      }
    })(j.contents || j, 0);
    return shelves;
  }

  YF.api = {
    bridge,
    call,
    extract,
    parseRenderer,
    parseLockup,
    PARAMS,
    HUBS,
    browse,
    feed,
    continueFeed,
    search,
    searchParams,
    related,
    channel,
    subscriptions,
    hub,
    historySections,
    rate,
    accounts,
    navigate: (url) => bridge('navigate', { url }, 5000),
    playerInfo: () => bridge('playerInfo', {}, 3000),
    home: (pages = 3) => feed('FEwhat_to_watch', pages),
    subsFeed: (pages = 2) => feed('FEsubscriptions', pages),
    history: (pages = 2) => feed('FEhistory', pages),
    liked: () => feed('VLLL', 1),
    watchLater: () => feed('VLWL', 1),
  };
})();

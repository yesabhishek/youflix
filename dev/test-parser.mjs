// Runs the content-script parser against saved InnerTube responses.
//   ./dev/fetch-fixtures.sh && node dev/test-parser.mjs
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fx = (f) => JSON.parse(fs.readFileSync(path.join(root, 'dev/fixtures', f), 'utf8'));
const win = { addEventListener() {}, postMessage() {}, location: { origin: 'https://www.youtube.com' } };
win.window = win;
const ctx = vm.createContext({ window: win, console, URL, setTimeout: () => 0, clearTimeout, MessageChannel: class { constructor() { this.port1 = {}; this.port2 = {}; } }, localStorage: { getItem() {}, setItem() {} } });
for (const f of ['util.js', 'store.js', 'api.js', 'engine.js', 'music.js']) {
  const p = path.join(root, 'src/content', f);
  if (fs.existsSync(p)) vm.runInContext(fs.readFileSync(p, 'utf8'), ctx, { filename: f });
}
const { api, util } = win.YF;
let failures = 0;
const check = (cond, msg) => { if (!cond) { failures++; console.log('  FAIL', msg); } };

function report(name, items, { needChannel = true, needViews = true } = {}) {
  console.log(`\n${name}: ${items.length} videos`);
  check(items.length >= 5, `${name}: expected >= 5 videos`);
  for (const v of items) {
    check(/^[\w-]{11}$/.test(v.id), `${name}: bad id ${v.id}`);
    check(v.title, `${name}: missing title for ${v.id}`);
    check(v.thumb, `${name}: missing thumb for ${v.id}`);
    if (needChannel) check(v.channel, `${name}: missing channel for ${v.id} "${v.title}"`);
    if (needViews && !v.live) check(v.views != null, `${name}: missing views for ${v.id} "${v.title}"`);
    check(v.live || v.duration > 60, `${name}: duration missing or short for ${v.id} (${v.duration})`);
  }
  const withCh = items.filter((v) => v.channelId).length;
  const withAge = items.filter((v) => v.ageDays != null).length;
  const withAnim = items.filter((v) => v.anim).length;
  console.log(`  channelId ${withCh}/${items.length}  age ${withAge}/${items.length}  animated ${withAnim}/${items.length}`);
  for (const v of items.slice(0, 3)) {
    console.log(`  • ${v.title.slice(0, 50).padEnd(50)} | ${(v.channel || '-').slice(0, 18).padEnd(18)} | ${util.fmtCount(v.views)} | ${util.fmtAge(v.ageDays)} | ${util.fmtClock(v.duration)}${v.live ? ' LIVE' : ''}`);
  }
}

report('search (videoRenderer)', api.extract(fx('search.json')).items);
const s2 = api.extract(fx('search2.json'));
report('search2 (videoRenderer)', s2.items);
check(!!s2.continuation, 'search2: continuation token');
const next = fx('next.json');
const rel = api.extract(next.contents.twoColumnWatchNextResults.secondaryResults);
report('related (lockupViewModel)', rel.items);
const ch = api.extract(fx('channel.json').contents);
report('channel uploads (lockupViewModel)', ch.items, { needChannel: false });
check(!!ch.continuation, 'channel: continuation token');

// Hubs: pass a stub caller through the hub() shelf logic
for (const f of ['hub_music.json', 'hub_gaming.json', 'hub_sports.json', 'hub_learning.json']) {
  const all = api.extract(fx(f)).items;
  report(`${f} (all shelves)`, all, { needChannel: false, needViews: false });
}

// Shorts must never leak through
const allText = ['hub_gaming.json', 'hub_music.json'].map((f) => api.extract(fx(f)).items).flat();
check(allText.every((v) => v.duration == null || v.duration > 60 || v.live), 'no shorts-length items');

// Tokenizer + parsers
console.log('\ntokenize:', util.tokenize('How I Built a Walnut Coffee Table (Full Build) | Woodworking'));
check(util.parseCount('1.8 billion views') === 1.8e9, 'parseCount billion');
check(util.parseCount('3.6M views') === 3.6e6, 'parseCount M');
check(util.parseCount('1,234 views') === 1234, 'parseCount commas');
check(util.parseAgeDays('17y ago') === 17 * 365, 'age y');
check(util.parseAgeDays('5mo ago') === 150, 'age mo');
check(util.parseAgeDays('Streamed 2 weeks ago') === 14, 'age streamed');
check(util.parseAgeDays('3 hours ago') === 3 / 24, 'age hours');
check(util.parseDuration('1:02:03') === 3723, 'duration h');

// ---- Music (YouTube Music / WEB_REMIX responses) ----
const M = win.YF.music;
const has = (f) => fs.existsSync(path.join(root, 'dev/fixtures', f));
if (has('m_charts_zz.json')) {
  const ch = M.shelves(fx('m_charts_zz.json'));
  const charts = ch.flatMap((s) => s.items.filter((i) => i.kind === 'playlist'));
  const artists = ch.flatMap((s) => s.items.filter((i) => i.kind === 'artist'));
  console.log(`\nmusic charts: ${charts.length} chart playlists, ${artists.length} artists; e.g. "${charts[0] && charts[0].title}", #${artists[0] && artists[0].rank} ${artists[0] && artists[0].title} (${artists[0] && artists[0].trend})`);
  check(charts.length >= 1 && charts.every((c) => /^VL/.test(c.browseId) && c.thumb), 'chart playlists parsed');
  check(artists.length >= 10 && artists.every((a) => a.rank && /^UC/.test(a.browseId)), 'top artists have rank + channel id');
  const pl = M.shelves(fx('m_chart_pl.json')).flatMap((s) => s.items.filter((i) => i.kind === 'track'));
  console.log(`chart playlist: ${pl.length} tracks; #1 "${pl[0].title}" by ${pl[0].artist} ${util.fmtClock(pl[0].duration)} trend=${pl[0].trend}`);
  check(pl.length >= 50 && pl.every((t) => /^[\w-]{11}$/.test(t.id) && t.title && t.rank), 'chart tracks have id, title, rank');
  check(pl.filter((t) => t.trend).length === pl.length, 'every chart track has a trend');
  const rel = M.shelves(fx('m_new.json')).flatMap((s) => s.items);
  const albums = rel.filter((i) => i.kind === 'album'), vids = rel.filter((i) => i.kind === 'video');
  console.log(`new releases: ${albums.length} albums/singles, ${vids.length} music videos`);
  check(albums.length >= 5 && albums.every((a) => /^MPREb/.test(a.browseId)), 'new releases are albums');
  check(vids.every((v) => /^[\w-]{11}$/.test(v.id) && v.title), 'music videos parse as videos');
  const moods = M.shelves(fx('m_moods.json')).flatMap((s) => s.items);
  console.log(`moods & genres: ${moods.length}, e.g. ${moods.slice(0, 4).map((m) => `${m.title} ${m.color}`).join(', ')}`);
  check(moods.length >= 20 && moods.every((m) => m.kind === 'mood' && m.params && /^#[0-9a-f]{6}$/.test(m.color)), 'moods have params + colour');
  const album = M.shelves(fx('m_album.json')).flatMap((s) => s.items.filter((i) => i.kind === 'track'));
  check(album.length >= 3 && album.every((t) => t.id && t.duration), 'album tracks have ids + durations');
}

console.log(failures ? `\n${failures} FAILURES` : '\nALL CHECKS PASSED');
process.exit(failures ? 1 : 0);

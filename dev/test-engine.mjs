// Runs the recommendation engine end-to-end on saved fixtures with a fake
// viewing history, and prints the rows it would build.
//   node dev/test-engine.mjs
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fx = (f) => JSON.parse(fs.readFileSync(path.join(root, 'dev/fixtures', f), 'utf8'));
const win = { addEventListener() {}, postMessage() {}, location: { origin: 'https://www.youtube.com' } };
win.window = win;
const ctx = vm.createContext({ window: win, console, URL, setTimeout: () => 0, clearTimeout, MessageChannel: class { constructor() { this.port1 = {}; this.port2 = {}; } }, localStorage: { getItem() {}, setItem() {} } });
for (const f of ['util.js', 'store.js', 'api.js', 'engine.js']) vm.runInContext(fs.readFileSync(path.join(root, 'src/content', f), 'utf8'), ctx, { filename: f });
const { api, engine: E, store } = win.YF;

let failures = 0;
const check = (c, m) => { if (!c) { failures++; console.log('  FAIL', m); } };

const wood = api.extract(fx('search.json')).items;
const space = api.extract(fx('search2.json')).items;
const mkbhd = api.extract(fx('channel.json').contents).items.map((v) => ({ ...v, channel: 'Marques Brownlee', channelId: 'UCBJycsmduvYEL83R_U4JriQ' }));
const learning = api.extract(fx('hub_learning.json')).items;
const music = api.extract(fx('hub_music.json')).items;
const related = api.extract(fx('next.json').contents.twoColumnWatchNextResults.secondaryResults).items;

// Pretend the user loves woodworking + space docs, watched a few to completion,
// bailed on one, and thumbed-down a music video.
const now = Date.now();
const state = store.state;
state.settings.hideWatched = true;
wood.slice(0, 4).forEach((v, i) => { state.progress[v.id] = { id: v.id, title: v.title, channel: v.channel, channelId: v.channelId, t: v.duration * (i === 0 ? 0.5 : 0.97), d: v.duration, at: now - i * 864e5 }; });
space.slice(0, 2).forEach((v) => { state.progress[v.id] = { id: v.id, title: v.title, channel: v.channel, channelId: v.channelId, t: v.duration * 0.97, d: v.duration, at: now - 2 * 864e5 }; });
state.feedback[music[0].id] = { v: -1, at: now, meta: store.slim(music[0]) };

const core = {
  home: [...learning.slice(0, 30), ...music.slice(0, 15), ...wood.slice(4, 12), ...space.slice(2, 10)],
  subsFeed: mkbhd.slice(0, 12),
  history: [...wood.slice(0, 4), ...space.slice(0, 2)],
  liked: space.slice(0, 3),
  subs: [{ id: 'UCBJycsmduvYEL83R_U4JriQ', name: 'Marques Brownlee', hasNew: true }],
};
const P = E.buildProfile({ ...core, state });
console.log('evidence:', P.evidence, ' prefDur:', Math.round(P.prefDur), 's');
const topics = E.topics(P, 4);
console.log('topics:', topics);
check(topics.length >= 1, 'found at least one topic');
check(topics.some((t) => t.includes('space')), 'topic words inside channel names are kept');
console.log('labels:', topics.map((t) => win.YF.engine.label(t, P)));

const A = E.homeA(core, P, state);
console.log('\nHERO:', A.hero && A.hero.title, `(${A.hero && A.hero._why})`);
const show = (r) => {
  console.log(`\n[${r.title}] ${r.items.length} items`);
  r.items.slice(0, 4).forEach((v) => console.log(`   ${String(v._match ?? '').padStart(3)}%  ${v.title.slice(0, 55).padEnd(55)}  ${(v.channel || '').slice(0, 16).padEnd(16)}  ${v._why || ''}`));
};
A.rows.forEach(show);

const cw = A.rows.find((r) => r.id === 'cw');
check(cw && cw.items.length === 1 && cw.items[0].id === wood[0].id, 'continue watching contains only the half-watched video');
const allIds = A.rows.filter((r) => r.id !== 'cw').flatMap((r) => r.items.map((v) => v.id));
check(new Set(allIds).size === allIds.length, 'no duplicates across rows');
check(!allIds.includes(music[0].id), 'thumbed-down video never shown');
check(!cw.items.some((v) => allIds.includes(v.id)), 'in-progress videos are not repeated in other rows');
check(!A.hero || !cw.items.some((v) => v.id === A.hero.id), 'billboard is not an in-progress video');
const again = E.watchAgain(state, core.history);
check(!again.some((v) => cw.items.some((c) => c.id === v.id)), 'Watch It Again excludes in-progress videos');
check(!allIds.some((id) => state.progress[id] && state.progress[id].t / state.progress[id].d > 0.9), 'finished videos hidden');
const top = A.rows.find((r) => r.id === 'top');
const woodSpace = new Set([...wood, ...space].map((v) => v.id));
const topShare = top.items.slice(0, 8).filter((v) => woodSpace.has(v.id)).length;
console.log(`\ntop-8 picks matching user's interests: ${topShare}/8`);
check(topShare >= 4, 'top picks lean toward the user\'s interests');

const B = E.homeB({ ...core, related: [{ seed: { id: wood[1].id, title: wood[1].title }, items: related }], searches: [{ topic: topics[0], items: wood.slice(6) }], hubs: [{ hub: { id: 'x', name: 'Learning' }, shelves: [{ title: 'Featured', items: learning.slice(30, 60) }] }] }, P, state, A.used);
B.forEach(show);

const S = E.subsRows({ subsFeed: core.subsFeed, liked: core.liked }, P, state);
console.log('\nSubscriptions rows:', S.map((r) => `${r.title} (${r.items.length})`).join(' | '));
check(S.length >= 2, 'subscriptions rows built');

console.log(failures ? `\n${failures} FAILURES` : '\nALL ENGINE CHECKS PASSED');
process.exit(failures ? 1 : 0);

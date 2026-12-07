# Youflix

[![CI](https://github.com/yesabhishek/youflix/actions/workflows/ci.yml/badge.svg)](https://github.com/yesabhishek/youflix/actions/workflows/ci.yml) · [Chrome Web Store](https://chromewebstore.google.com/detail/pkblkenbbpimiaeenheacfcnkhbaiknh) · [Privacy policy](PRIVACY.md) · MIT licensed

![Youflix home](store/screenshots/screenshot-1.png)

A Chrome extension that turns YouTube into a Netflix-style home: no Shorts, no clutter, a handful of calm tabs, and a recommendation engine that runs on your own computer.

| Tab | What's in it |
| --- | --- |
| **Home** | Big billboard with a muted preview, then rows: Continue Watching, Top Picks for You, New from Your Subscriptions, Top 10 for You Today, Because You Watched…, Fresh in *your topics*, category picks (Music, Gaming, News, Sports, Learning), Hidden Gems, Explore Something New. |
| **Subscriptions** | **Group by** For you, Day, Week, Month or Channel, each group with its count and how many you haven't watched, plus an **Unwatched only** switch and **Show older videos**. "For you" keeps the channel avatars (red dot = new uploads), Latest from Your Channels, Picked for You, a row per favourite channel and an endless "Everything New" grid. |
| **Continue Watching** | **In progress:** everything you stopped partway through, from this browser **and** your YouTube history on other devices, with progress bars and time left; mark one as watched (✓✓) and it leaves the list. Also My List, Watch Later and Watch It Again. **History:** everything you've watched, in YouTube's own day sections, loading older days as you scroll. |
| **Liked** | Your YouTube liked videos, newest first, with a **Loved** row on top. |
| **Music** | A quiet, minimal music app over YouTube Music, in three sections. **Listen Now:** Recently Played, Quick Picks, New Releases and a couple of YouTube Music's own shelves. **Charts:** Top Songs, chart playlists and Top Artists for Global or ~70 countries. **Browse:** moods and genres. Search finds songs, albums and artists and plays songs audio-only. |

Hover any video for the expanding preview card (match %, play, add to My List, rating, mark as watched, not interested, more info); it waits a moment so a pass-over doesn't open it. The **✓✓ Mark as watched** and **⊘ Not interested** buttons also sit on every thumbnail. Rate like Netflix: **Not for me**, **I like this** or **Love this!** ("Love" counts nearly twice as much); ratings are saved to your YouTube account too (like, dislike or neither), so they show up in Liked. Press `/` to search; results show channel, upload time and views, with filters for upload date (last hour to this year), length and sort order.

**Profiles:** the profile menu lists your YouTube channels and every Google account signed in to the browser; **Switch profile** opens a Netflix-style "Who's watching?" screen. Switching uses YouTube's own account switcher, and each profile keeps its own Youflix data: thumbs, watch progress, My List, hidden channels and recommendations never mix between profiles.

## Music

Data comes from YouTube Music's own API (the same one music.youtube.com uses), called from youtube.com. Pick a chart country from the **Charts for** menu; Youflix remembers it. On the Music tab the search box searches YouTube Music, and songs play in listening mode (cover art, no video, 144p in the background to save data). Songs play in the cinema player as a real queue: YouTube's own playlist for charts, albums and playlists, or an instant queue for Shuffle. While a song from Music plays, the top of the player shows **Playing from … · 3 of 100**, and the drawer button opens **Up Next** with the whole queue.

## Cinema player

Videos open in a full-window, Netflix-style player. YouTube's own player still does the playback, so ads, captions, quality and watch history all keep working; Youflix stretches it to the window and draws its own controls:

- Red progress bar with frame previews while you scrub, and time remaining
- Play/pause, back/forward 10 s, volume, **Channel** Title, next video, More Like This drawer, subtitles, speed, full screen
- Controls and cursor hide after 3 s; after 5 s paused you get a "You're watching" screen with the title and description
- In the last 15 s an **Up next** card counts down to your top-ranked next video (Cancel keeps you here)
- **Details & comments** drops back to the normal page (description, comments, likes); the red **Cinema** button returns
- **Speed:** pinch out on the trackpad to speed up, pinch in to slow down, from 0.25× up to 16× (the browser's limit), shown in an on-screen indicator and a badge on the speed button. Press and hold the video to double the speed until you let go. `>` / `<` also work. Above 4× the browser may mute sound; if YouTube can't keep up with a very high speed, Youflix steps down instead of fighting it.
- **Quality:** pick Auto, 4K, 1440p, 1080p, 720p, 480p, 360p, 240p or 144p (only what the video offers); the choice is remembered. Listening mode drops the hidden video to 144p to save data.
- **Pause screen:** title, channel logo and subscribers, views, age and description.
- **Rate this:** whenever a video is paused or finished, **Not for me / I like this / Love this!** appear above the controls (there's also a thumbs button in the control bar). Your existing YouTube like shows up there too.
- **Audio only:** a button at the top of the player hides the video on any video (music from the Music tab starts that way).
- Keys: Space/K play-pause, ←/→ or J/L 10 s, ↑/↓ volume, M mute, F full screen, C subtitles, Shift+N next, `>` / `<` speed

Turn it off in the popup ("Cinema player") to keep YouTube's normal watch page.

## Install

1. Open `chrome://extensions` and switch on **Developer mode** (top right).
2. Click **Load unpacked** and pick this folder.
3. Open [youtube.com](https://www.youtube.com/) while signed in.

Turn it on or off from the toolbar popup, the **Switch to classic YouTube** item in the profile menu, or **Alt+Shift+Y**.

## How the recommendation engine works

Code: `src/content/engine.js`. It runs entirely in your browser.

**1. Taste profile.** Rebuilt on every load from raw signals, so it never drifts:

| Signal | Effect |
| --- | --- |
| Subscriptions | channel prior (guide order ≈ how much you watch them) |
| Liked videos | strong channel + topic boost |
| YouTube watch history | boost weighted by how much of each video you finished |
| Local watch progress | `1 + 2.5 × completion` for the channel; bailing in the first 45 s is a small negative |
| 👍 / 👎 in Youflix | +4 / −5 channel, ±topics |
| Clicks, My List | small boosts |
| "Don't recommend channel" | hard block |

Signals decay over time (30-day half-life for watching, 120 days for thumbs). Topics are title and keyword unigrams and bigrams, so you get "space documentary" and not just "space".

**2. Scoring.** Every candidate (YouTube's own home feed, subscriptions, related videos of what you watched, searches on your top topics, category hubs) gets:

```
1.15·channel affinity + 1.0·TF-IDF topic match + 0.35·freshness + 0.2·popularity
+ 0.5·YouTube's own rank + 0.15·fits your usual video length
− 0.55·shown-but-ignored fatigue − 1.5·already watched + small exploration noise
```

**3. Rows.** Filled with a diversity pass: at most 1–3 videos per channel, near-duplicate titles penalised, and no video repeated across rows. The "% Match" on cards is the video's percentile in today's pool. "Why you're seeing this" explains the strongest factor.

Open **profile menu → Your taste profile** to see what it has learned, hide channels, or reset it.

## What it removes

Shorts everywhere (feeds, shelves, search, sidebar, the Shorts tab; `/shorts/` links redirect to the normal player), feed ads, posts, mixes and playlists, upcoming premieres, merch shelves, and optionally anything under 60 seconds. On video pages, focus mode swaps YouTube's sidebar and end-screen wall for a ranked **More Like This** column.

## Privacy

- Data comes from YouTube's own internal API (`/youtubei/v1/browse|next|search|guide|account/accounts_list`), called from youtube.com with your existing session, the same way youtube.com does. Those are read-only. The only write the bridge allows is your rating of a single video (`like/like`, `like/dislike`, `like/removelike`), when you click a rating.
- Your taste profile, watch progress, My List and thumbs live in `chrome.storage.local`, kept separately for each YouTube profile (keyed by a hash of YouTube's account id; signed out is its own "Guest" profile). Nothing is sent anywhere else.
- Billboard previews use `youtube-nocookie.com`, so they don't end up in your watch history.

## Project layout

```
manifest.json
src/bridge.js           MAIN-world bridge: InnerTube calls, SPA navigation, player info
src/content/util.js     parsing helpers, tokenizer, DOM builder (no innerHTML: YouTube enforces Trusted Types)
src/content/store.js    chrome.storage state + response cache
src/content/api.js      bridge client + one parser for every YouTube renderer format
src/content/engine.js   recommendation engine
src/content/ui.js       tiles, rows, hover cards, billboard, modal, taste panel
src/content/pages.js    Home / Subscriptions / Continue Watching + History / Liked / Search / Channel
src/content/watch.js    progress tracking + More Like This on video pages
src/content/app.js      routing, nav, on/off lifecycle, actions
src/styles/youflix.css  all styles, scoped to html.yf-on / #yf-root
src/content/music.js    Music tab: Listen Now, Charts, Browse, song search, albums, queue playback
src/content/cinema.js   Netflix-style player on /watch
src/content/profiles.js "Who's watching?" profile switcher
src/brand/              wordmark.svg, mark.svg (app icon), y.svg: one shared Y
src/popup/              toolbar popup (on/off + settings)
src/background.js       Alt+Shift+Y toggle, OFF badge
dev/                    tests and a local preview harness
```

## Development

```bash
./dev/fetch-fixtures.sh      # save real YouTube responses to dev/fixtures/
node dev/test-parser.mjs     # parser against those responses
node dev/test-engine.mjs     # engine end-to-end with a fake viewing history
node dev/serve.mjs           # preview harness at http://localhost:4173/
```

The preview harness runs the real content scripts with a mocked `chrome.storage` and a mock bridge that serves the saved fixtures.

To test the real extension on live YouTube without touching your own browser profile:

```bash
./dev/headless.sh &                     # throwaway headless Brave/Chrome with the extension, DevTools on :9333
node dev/cdp.mjs 9333 '[["size",1440,900],["goto","https://www.youtube.com/watch?v=aqz-KE-bpKQ"],["wait",6000],["shot","/tmp/cinema.png"]]'
```

Brand: `src/brand/*.svg` are the source of truth. `python3 dev/render-icons.py` re-renders the toolbar PNGs from the same Y geometry, and `dev/brand.html` (via `node dev/serve.mjs`) shows everything side by side. After editing the extension, click the reload icon on its card in `chrome://extensions`, then refresh YouTube.

## Known limits

- YouTube changes its internal formats often. The parser handles today's `lockupViewModel`, `videoRenderer`, `videoCardRenderer` and playlist formats; re-run `fetch-fixtures.sh` and the parser test when something looks off.
- View counts and dates are parsed from English text. With YouTube set to another language, dates may show as unknown.
- Desktop `www.youtube.com` only (not `m.youtube.com` or YouTube Music).
- Youflix data stays on this browser: the same profile on another computer starts fresh there (YouTube's own feeds, history and likes do follow you).

## Contributing

Issues and pull requests are welcome.

1. Load the folder unpacked in `chrome://extensions` (Developer mode → Load unpacked).
2. Make your change; keep it dependency-free (plain JS, no build step) and never use `innerHTML` (YouTube enforces Trusted Types).
3. Run the checks: `./dev/fetch-fixtures.sh && node dev/test-parser.mjs && node dev/test-engine.mjs`, and `./dev/package.sh`.
4. Try it on live YouTube (or headless with `./dev/headless.sh` + `dev/cdp.mjs`), then open a PR. CI runs on every PR.

## Releasing (CI/CD to the Chrome Web Store)

Merging to `main` with a new `version` in `manifest.json` publishes automatically: `.github/workflows/release.yml` builds the zip, uploads it to the Chrome Web Store, submits it for review (it goes live when Google approves), tags `vX.Y.Z` and creates a GitHub release. Merges that don't bump the version only run CI.

One-time setup (repository → Settings → Secrets and variables → Actions):

| Secret | Value |
| --- | --- |
| `CWS_EXTENSION_ID` | `pkblkenbbpimiaeenheacfcnkhbaiknh` |
| `CWS_CLIENT_ID` | OAuth client ID |
| `CWS_CLIENT_SECRET` | OAuth client secret |
| `CWS_REFRESH_TOKEN` | refresh token for the publisher account |

To get the last three: in Google Cloud Console create a project, enable the **Chrome Web Store API**, configure the OAuth consent screen (External, add yourself as a test user), create an **OAuth client ID** of type *Desktop app*, then run `npx chrome-webstore-upload-keys` and follow the prompts. Note the Web Store only accepts an upload while no other version of the item is in review.

## License

MIT. See [LICENSE](LICENSE). Youflix is an independent project and is not affiliated with, endorsed by or sponsored by YouTube or Google.

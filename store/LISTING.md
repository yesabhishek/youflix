# Chrome Web Store listing: Youflix 1.0.0

Everything to paste into the Chrome Web Store Developer Dashboard.

**Upload:** `dist/youflix-1.0.0.zip` (rebuild with `./dev/package.sh`).

## Account (Dashboard → Account)

| Field | Value |
| --- | --- |
| Publisher display name | Abhishek Choudhury |
| Website | https://www.abhishekchoudhury.com (verify ownership in Google Search Console first, or the site link won't show) |
| Contact email | your email (must be verified) |

## Store listing

**Name:** Youflix

**Summary** (from the manifest, 114 chars):
A cinematic, Shorts-free YouTube: full-screen player, music charts and a private, on-device recommendation engine.

**Category:** Entertainment
**Language:** English

**Description:**

```
Youflix turns YouTube into a calm, cinematic place to watch and listen. No Shorts, no clutter, and recommendations that are worked out on your own computer.

HOME, REIMAGINED
• A big billboard for today's top pick, then rows built for you: Continue Watching, Top Picks, New from Your Subscriptions, Top 10 for You Today, Because You Watched…, topics you love, hidden gems and something new to explore
• Hover any video for a preview card with a match score and the reason it was recommended
• Not for me / I like this / Love this!, My List, and "Don't recommend this channel" teach it what you like. Likes are saved to your YouTube account too
• Mark as watched or Not interested, right on the thumbnail

FIVE SIMPLE TABS
• Home: everything worth watching, from everywhere
• Subscriptions: your channels' newest videos, grouped by day, week, month or channel, with what you haven't watched yet
• Continue Watching: everything you started, on this computer and on your other devices, right where you left off, plus your full history
• Liked: every video you've liked
• Music: a calm, minimal music app with charts for 70 countries, new releases, moods and genres, and song search

PROFILES
• "Who's watching?": switch between your YouTube channels and Google accounts like Netflix profiles
• Each profile keeps its own recommendations, thumbs, Continue Watching and My List

A REAL CINEMA PLAYER
• Full-window player with scrub previews, ±10 seconds, subtitles and speed
• Pinch on your trackpad to change speed (0.25× to 16×), or press and hold for double speed
• "Up next" countdown, a More Like This drawer, and "You're watching" when you pause
• Rate the video when you pause or finish it
• Audio only for any video
• Details & comments are one click away

MUSIC, AUDIO FIRST
• Play any chart, album, playlist or search result as a queue, or shuffle it
• Listening mode shows cover art instead of the video, with your queue on screen

NO SHORTS, NO CLUTTER
• Shorts are removed everywhere; Shorts links open in the normal player
• Feed ads, posts and promos are tidied away

PRIVATE BY DESIGN
• Your taste profile, watch progress and lists stay in your browser
• No accounts, no analytics, no servers of ours. Youflix only talks to YouTube, as you
• Switch back to classic YouTube anytime from the toolbar button or Alt+Shift+Y

Youflix is an independent project and is not affiliated with, endorsed by or sponsored by YouTube or Google.
```

**Graphics**

| Asset | File |
| --- | --- |
| Store icon (128×128) | `icons/icon128.png` |
| Screenshots (1280×800) | `store/screenshots/screenshot-1.png` … `screenshot-5.png`, in that order |
| Small promo tile (440×280) | `store/promo-small-440x280.png` |
| Marquee promo tile (1400×560, optional) | `store/promo-marquee-1400x560.png` |

## Privacy practices tab

**Single purpose:**
Youflix redesigns youtube.com into a distraction-free, cinematic viewing and listening experience, with on-device personalised recommendations.

**Permission justifications:**

| Permission | Justification |
| --- | --- |
| `storage` | Saves the user's settings, watch progress (for Continue Watching), My List, thumbs up/down and the on-device taste profile, plus a short-lived cache of YouTube responses, kept separately for each YouTube profile. Stored locally with chrome.storage; never sent anywhere. |
| `activeTab` | Lets the toolbar popup's "Open YouTube" button reuse the current tab when it is already on YouTube instead of opening a new one. |
| Content script on `https://www.youtube.com/*` | Required to restyle YouTube's pages, remove Shorts, show the Youflix home, player and music screens, and read YouTube's own data (feeds, search, playlists) as the signed-in user. Runs only on www.youtube.com. |
| `web_accessible_resources` (brand SVGs) | The Youflix logo files shown inside the YouTube page. Served with dynamic URLs. |

**Remote code:** No, I am not using remote code. All JavaScript ships in the package; no eval, no remotely hosted scripts.

**Data usage.** Tick nothing under "collected": Youflix processes data only locally and transmits nothing to the developer or third parties. Then certify all three:
- I do not sell or transfer user data to third parties, outside of the approved use cases
- I do not use or transfer user data for purposes that are unrelated to my item's single purpose
- I do not use or transfer user data to determine creditworthiness or for lending purposes

**Privacy policy URL:** https://github.com/yesabhishek/youflix/blob/main/PRIVACY.md (the policy lives in `PRIVACY.md` in this repo).

## Distribution

Public, all regions.

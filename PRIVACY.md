# Youflix Privacy Policy

Effective 7 December 2026 (updated for version 1.2.1) · Publisher: Abhishek Choudhury · Source code: [github.com/yesabhishek/youflix](https://github.com/yesabhishek/youflix)

Youflix is a browser extension that redesigns youtube.com. It is built so that your data stays on your own device.

## What Youflix stores

Using your browser's local extension storage (`chrome.storage.local`), Youflix keeps:

- Your settings (for example, whether Youflix is on, how Subscriptions are grouped, and the music chart country you picked)
- Watch progress for videos you play, so Continue Watching can resume them, and the videos you mark as watched
- Your My List, ratings (Not for me / I like this / Love this!), videos you marked "Not interested", hidden channels, and which recommendations you clicked or were shown
- Songs you recently played from the Music tab
- A short-lived cache of YouTube pages it has loaded, to make the app faster

Everything except your settings is kept separately for each YouTube profile (account or channel) you use, so profiles never see each other's ratings, progress or recommendations. To tell profiles apart, Youflix reads YouTube's internal id for the signed-in account and stores only a one-way hash of it, plus the profile's display name and picture for the toolbar popup.

From these, Youflix computes a taste profile on your device to rank recommendations. You can view it in *Your taste profile*, reset it from the toolbar popup, or remove everything by uninstalling the extension.

## What Youflix sends, and to whom

Youflix has no servers and sends nothing to the developer or to any third party. It does not use analytics, advertising or tracking.

To show your feeds, history, liked videos, search results, playlists and music, and the list of accounts you can switch between, Youflix asks YouTube for them from within youtube.com, using the session you are already signed in with, the same way the YouTube website itself does. Those requests go only to YouTube (Google), under [Google's Privacy Policy](https://policies.google.com/privacy). Video previews use YouTube's privacy-enhanced domain (youtube-nocookie.com).

## Changes to your YouTube account

Youflix changes your YouTube account in one way only, and only when you ask it to: when you rate a video, it sets that video's like on YouTube ("I like this" and "Love this!" like it, "Not for me" dislikes it, and removing your rating clears it), so your ratings also appear in your YouTube Liked videos. When you pick another profile in "Who's watching?", Youflix opens YouTube's own account-switching link for that account. It does not post, comment, subscribe or change any other setting.

## What Youflix does not do

- It does not collect, sell or share personal information
- It does not read pages other than www.youtube.com
- It does not run code downloaded from the internet

## Children

Youflix is not directed at children under 13 and collects no information from anyone.

## Changes and contact

If this policy changes, the new version will be posted here with a new effective date; earlier versions stay in this file's history on GitHub. Questions: open an issue at [github.com/yesabhishek/youflix/issues](https://github.com/yesabhishek/youflix/issues).

*Youflix is an independent project and is not affiliated with, endorsed by or sponsored by YouTube or Google.*

# 4chan Thread Slideshow

Userscript turning 4chan, 4archive and FoolFuuka archive threads into a keyboard-driven fullscreen slideshow.

[![Userscript](https://img.shields.io/badge/userscript-v1.9-blue)](4chan-thread-slideshow.user.js) [![License: MIT](https://img.shields.io/badge/license-MIT-brightgreen)](LICENSE) [![No dependencies](https://img.shields.io/badge/dependencies-none-lightgrey)](#how-it-works)

Threads bury their images behind thumbnails and endless scrolling. This script plays them as a fullscreen slideshow instead.

## What it does

- Opens every image in a thread as a fullscreen slideshow.
- Works on live threads and on archive mirrors.
- Driven from the keyboard on a desktop, and from swipes on a phone, so you never go back to the thumbnails.

Images are always taken at full resolution. On an archive that matters: the reverse-search links beside each post (View Same, Google, iqdb, SauceNAO) carry the thumbnail, and only the file link carries the original.

## While it loads, and when it cannot

A panel in the middle of the screen says what is happening, in place of the browser's own broken-image icon.

| State | Shown |
| --- | --- |
| Loading | A spinner, **Loading…**, and the file name |
| Broken | **Image unavailable**, the reason, two reload buttons, and a link that opens the file in a new tab |

The reason is as precise as the browser allows, which depends on where the file lives:

- **Same host as the page** — the real status is readable, so the panel names it: `HTTP 404 — Not found`, `HTTP 403 — Forbidden`, `HTTP 429 — Rate limited`. Archives do rate-limit, and that one is worth telling apart from a deleted file: it clears on its own.
- **Another host** — 4chan serves its files from `i.4cdn.org`, and the browser blocks the response before the script can read it. The panel says so plainly rather than guessing at a code. The link is there either way, so one click settles it.

HTTP/2 drops the reason phrase, so a bare `429` arrives with an empty `statusText`. Common codes carry their own label for that reason.

### Controls

| | |
| --- | --- |
| `→` `space` / `←` | Next / previous image |
| `Home` / `End` | First / last image |
| Mouse wheel | Next / previous image |
| **Swipe left / right** | Next / previous image |
| **Tap the left / right edge** | Previous / next image |
| `Ctrl+↓` | Save the image |
| `Esc` | Close |

The image follows your finger as you swipe and snaps back if you let go too early, so a swipe reads as dragging the picture aside rather than as an invisible button.

Each edge is the outer 30% of the width. The middle 40% is deliberately inert: that is where the picture is being looked at, and a stray tap there should not move anything. A tap only counts when the finger barely moves and lifts within 400&nbsp;ms, so a press or a hesitant drag does nothing. On a large phone the edges are far easier to reach with a thumb than a full swipe across the screen.

A gesture is only taken as a swipe when it travels at least 45&nbsp;px, stays mostly horizontal, and takes under a second. Anything else is left alone: a tap, a pinch, a vertical scroll, and any gesture that starts on a control. The overlay declares `touch-action: pan-y pinch-zoom`, so vertical panning and pinch-to-zoom stay with the browser and only horizontal gestures reach the script.

### Reloading

Not every failure is final. A rate limit clears on its own, and so does a server hiccup, so the panel offers two ways back:

- **Reload this image** — just the one on screen.
- **Reload all N failed** — every image in the thread that would not load. It appears only when more than one has failed.

Two details decide whether reloading actually helps:

- A failed response can sit in the browser cache, a `429` included, and a plain reload would be answered from that cache and fail identically. Each retry therefore carries a throwaway parameter to miss it. The canonical URL is what stays in the thread list, in the panel link and in the saved file name.
- Retries go out **three at a time**. A rate limit is the usual reason to be retrying at all, and firing a whole thread at once would only earn another one.

The count is known before you ever reach a broken image, because preloading records every failure as it goes. A toast reports the outcome: `Recovered 3 of 7 images`, or `Still unavailable: 7 images`.

## Saving an image

`Ctrl+↓`, or the save button in the toolbar. The file is written to disk; it is never opened in a tab.

Which route it takes depends on the same boundary:

- **Same host as the page** — the file is read into a blob and saved from the page itself.
- **Another host** — `GM_download` hands it to Tampermonkey, which is not bound by the page's origin.

That second route is why the script asks for `@grant GM_download` and lists each image host under `@connect`. Without it a cross-origin save cannot work at all: `fetch` is refused, and a plain `<a download>` is ignored across origins, so the browser navigates to the file instead of saving it. Adding another archive therefore needs an `@connect` line for the host that serves its files, alongside the `@match`.

## Where it runs

- `boards.4chan.org/*/thread/*`
- `4archive.org/board/*/thread/*`
- `archiveofsins.com/*/thread/*`

Covering another [FoolFuuka](https://github.com/FoolCode/FoolFuuka) archive is a single `@match` line and nothing else, because that adapter recognises the software by its markup rather than by a domain.

## Installation

1. Install [Tampermonkey](https://www.tampermonkey.net/) for your browser.
2. Open [`4chan-thread-slideshow.user.js`](4chan-thread-slideshow.user.js) and click **Raw**.

Tampermonkey picks up the install prompt automatically. Updates are served through `@updateURL`, so later versions are offered without reinstalling.

## How it works

A single `.user.js` file of plain DOM code: no build step, no bundler, no external library.

The three sites publish the same threads in very different markup, so everything except the site adapters is shared — the overlay, preloading, keyboard and wheel handling, and saving the current image. An adapter answers two questions and nothing else: where the nav bar is, and which links point at the full-resolution files.

| Site | Button sits in | Image links |
| --- | --- | --- |
| 4chan | `.navLinks.desktop` | the first `.fileText` link of each post |
| 4archive | floats over the page | the first direct child link of `.fileText` |
| FoolFuuka | `.letters` | `a.thread_image_link` |

A page that no adapter recognises is left untouched, since an `@match` can be wider than the adapters behind it.

## Known limitations

- Selectors track each site's current markup and will need updating when it changes.
- The FoolFuuka adapter was checked against archiveofsins. Other archives running the same software should work unchanged, but none has been tested.
- 4archive could not be reached while v1.4 was prepared, so its adapter is unchanged from v1.3 by construction rather than retested.
- A file on another host cannot be diagnosed beyond "no readable answer": a deleted file and a blocked response look identical from the page. Only the link can tell them apart.
- Tampermonkey asks once before the first cross-origin download, since `GM_download` is a granted API.
- Swiping is deliberately horizontal only. Swipe-down-to-close was left out: it is too easy to trigger by accident while scrolling, and `Esc` or the close button already do the job.

## History

- **v1.9** — tap the left or right edge of the screen to move between images.
- **v1.8** — swipe left or right to move between images on a touch screen, with the image following the finger.
- **v1.7** — reload buttons on the error panel, for the current image or for every failed one at once. Retries miss the browser cache and go out three at a time, so a rate limit is not simply re-earned.
- **v1.6** — saving an image from 4chan opened it in a tab instead of downloading it. `GM_download` now handles files the page may not read, and no failure path opens a tab any more.
- **v1.5** — a loading panel in the middle of the screen, and a named reason plus a link whenever an image will not load. Preloading now counts failures too, where one dead file used to stop the "preloaded" notification from ever firing.
- **v1.4** — FoolFuuka archives supported, starting with archiveofsins. Site detection moved from a single boolean to an adapter table, which is what made a third site practical.
- **v1.3** — 4chan and 4archive.

## License

[MIT](LICENSE) — use it, change it, redistribute it, no strings attached.

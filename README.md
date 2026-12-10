# 4chan Thread Slideshow

Userscript turning 4chan, 4archive and FoolFuuka archive threads into a keyboard-driven fullscreen slideshow.

[![Userscript](https://img.shields.io/badge/userscript-v1.4-blue)](4chan-thread-slideshow.user.js) [![License: MIT](https://img.shields.io/badge/license-MIT-brightgreen)](LICENSE) [![No dependencies](https://img.shields.io/badge/dependencies-none-lightgrey)](#how-it-works)

Threads bury their images behind thumbnails and endless scrolling. This script plays them as a fullscreen slideshow instead.

## What it does

- Opens every image in a thread as a fullscreen slideshow.
- Works on live threads and on archive mirrors.
- Driven from the keyboard, so you never go back to the thumbnails.

Images are always taken at full resolution. On an archive that matters: the reverse-search links beside each post (View Same, Google, iqdb, SauceNAO) carry the thumbnail, and only the file link carries the original.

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

## History

- **v1.4** — FoolFuuka archives supported, starting with archiveofsins. Site detection moved from a single boolean to an adapter table, which is what made a third site practical.
- **v1.3** — 4chan and 4archive.

## License

[MIT](LICENSE) — use it, change it, redistribute it, no strings attached.

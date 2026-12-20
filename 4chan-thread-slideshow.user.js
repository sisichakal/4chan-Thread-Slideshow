// ==UserScript==
// @name         _4chan Thread Slideshow
// @namespace    http://tampermonkey.net/
// @version      1.9
// @description  Add slideshow functionality to 4chan, 4archive and FoolFuuka archive threads
// @updateURL    https://raw.githubusercontent.com/sisichakal/4chan-Thread-Slideshow/main/4chan-thread-slideshow.user.js
// @downloadURL  https://raw.githubusercontent.com/sisichakal/4chan-Thread-Slideshow/main/4chan-thread-slideshow.user.js
// @match        https://boards.4chan.org/*/thread/*
// @match        https://4archive.org/board/*/thread/*
// @match        https://archiveofsins.com/*/thread/*
// @grant        GM_download
// @connect      i.4cdn.org
// @connect      is2.4chan.org
// @connect      archiveofsins.com
// @connect      4archive.org
// ==/UserScript==

(function() {
    'use strict';

    let currentIndex = 0;
    let aImages = [];
    let bIsOpen = false;
    let aPreloadedImages = [];

    // Incremented on every navigation. A load or error event that carries an
    // older token belongs to an image the viewer has already left behind.
    let nLoadToken = 0;

    // Every image that would not load, by URL. Filled during preloading, so
    // the count is known before the viewer ever reaches a broken one, and
    // kept in step as images are retried.
    const mFailures = new Map();

    // Retries go out a few at a time. A rate limit is the usual reason to be
    // retrying at all, and firing a whole thread at once would only earn
    // another one.
    const RETRY_CONCURRENCY = 3;
    let bRetrying = false;

    // Swipe thresholds. A tap must not move the slideshow, and neither must a
    // vertical gesture, so a swipe has to travel far enough, stay mostly
    // horizontal, and not take all day.
    const SWIPE_MIN_DISTANCE = 45;   // px
    const SWIPE_MAX_OFF_AXIS = 0.8;  // |dy| allowed, as a share of |dx|
    const SWIPE_MAX_DURATION = 1000; // ms

    // Tap zones. A thumb reaches the edges of a big phone far more easily
    // than it crosses the screen, so tapping a side is often quicker than
    // swiping. The middle is left inert on purpose: that is where the picture
    // is being looked at, and a stray tap there must not move anything.
    const TAP_ZONE_SHARE = 0.3;  // share of the width taken by each side
    const TAP_MAX_TRAVEL = 12;   // px, past this it is a drag, not a tap
    const TAP_MAX_DURATION = 400; // ms, past this it is a press

    // The gesture in progress, or null.
    let oSwipe = null;

    // The three sites publish the same threads in very different markup, so
    // everything except these adapters is shared. An adapter only says where
    // its site keeps the nav bar and the full-resolution image links.
    const SITES = [
        {
            key: '4chan',
            matches: () => location.hostname === 'boards.4chan.org',
            navBar: () => document.querySelector('.navLinks.desktop'),
            imageLinks: () => [...document.querySelectorAll('.post')]
                .map(oPost => oPost.querySelector('.fileText a'))
                .filter(Boolean),
        },
        {
            key: '4archive',
            // The first direct <a> child of .fileText is the raw image link.
            // Every link after it (Google, Yandex, Bing) is a sibling, not a
            // direct child, so :first-of-type keeps them out.
            matches: () => location.hostname === '4archive.org',
            navBar: () => null,
            imageLinks: () => [...document.querySelectorAll('.file .fileText > a:first-of-type')],
        },
        {
            key: 'foolfuuka',
            // Recognised by its markup rather than its domain: FoolFuuka runs
            // archiveofsins and most other 4chan archives, so covering another
            // one is a single @match line and nothing else.
            //
            // a.thread_image_link is the full-resolution file. The filename
            // link beside it points at the same file, and the reverse-search
            // links (View Same, Google, iqdb, SauceNAO) carry the thumbnail,
            // which is why this selector is used instead of a href match.
            matches: () => document.querySelector('article a.thread_image_link') !== null,
            navBar: () => document.querySelector('.letters'),
            imageLinks: () => [...document.querySelectorAll('a.thread_image_link')],
        },
    ];

    const SITE = SITES.find(oSite => oSite.matches());

    // Create slideshow button
    function createSlideshowButton() {
        let oAnchor = document.createElement('a');
        const oNavBar = SITE.navBar();

        if (oNavBar) {
            oNavBar.insertBefore(oAnchor, oNavBar.firstChild);
        } else {
            // No nav bar to sit in, so the button floats over the page.
            const oWrapper = document.createElement('div');
            oWrapper.style.cssText = `
                position: fixed;
                bottom: 20px;
                right: 20px;
                z-index: 9999;
            `;
            oWrapper.appendChild(oAnchor);
            document.body.appendChild(oWrapper);
        }

        oAnchor.id = 'slideshow-btn';
        oAnchor.href = '#';
        oAnchor.style.cssText = `
            display: inline-flex;
            align-items: center;
            gap: 6px;
            padding: 6px 12px;
            background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
            color: white;
            text-decoration: none;
            border-radius: 6px;
            font-weight: bold;
            font-size: 13px;
            transition: all 0.3s ease;
            box-shadow: 0 2px 8px rgba(102, 126, 234, 0.3);
            margin-right: 8px;
        `;

        oAnchor.innerHTML = `
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <rect x="2" y="7" width="20" height="15" rx="2" ry="2"></rect>
                <polyline points="17 2 12 7 7 2"></polyline>
            </svg>
            Slideshow
        `;

        oAnchor.addEventListener('mouseenter', () => {
            oAnchor.style.transform = 'translateY(-2px)';
            oAnchor.style.boxShadow = '0 4px 12px rgba(102, 126, 234, 0.4)';
        });

        oAnchor.addEventListener('mouseleave', () => {
            oAnchor.style.transform = 'translateY(0)';
            oAnchor.style.boxShadow = '0 2px 8px rgba(102, 126, 234, 0.3)';
        });

        oAnchor.addEventListener('click', (e) => {
            e.preventDefault();
            openSlideshow();
        });
    }

    // Get all images from posts
    function getPostImages() {
        const aResult = [];

        SITE.imageLinks().forEach(oLink => {
            const url = oLink.href;
            if (/\.(jpg|jpeg|png|gif|webp)(\?.*)?$/i.test(url)) {
                aResult.push(url);
            }
        });

        // Deduplicate: a thread can quote the same file more than once.
        return [...new Set(aResult)];
    }

    // Preload all images
    function preloadImages() {
        aPreloadedImages = [];
        let loadedCount = 0;

        let failedCount = 0;

        aImages.forEach((url, index) => {
            const oImg = new Image();
            // Failures count towards the total too. Counting successes alone
            // meant a single dead file kept the notification from ever firing.
            function settle() {
                loadedCount++;
                if (loadedCount === aImages.length) {
                    showToast(failedCount === 0
                        ? 'All images preloaded'
                        : `${aImages.length - failedCount} of ${aImages.length} images preloaded, ${failedCount} unavailable`);
                }
            }
            oImg.onload = () => { mFailures.delete(url); settle(); };
            oImg.onerror = () => { failedCount++; mFailures.set(url, null); settle(); };
            oImg.src = url;
            aPreloadedImages[index] = oImg;
        });
    }

    // Show toast notification
    function showToast(message) {
        const oToast = document.createElement('div');
        oToast.textContent = message;
        oToast.style.cssText = `
            position: fixed;
            top: 70px;
            right: 20px;
            background-color: rgba(255, 255, 255, 0.9);
            color: #000;
            padding: 12px 16px;
            border-radius: 4px;
            z-index: 10002;
            font-family: Arial, sans-serif;
            font-size: 14px;
            box-shadow: 0 2px 8px rgba(0,0,0,0.3);
        `;
        document.body.appendChild(oToast);
        setTimeout(() => oToast.remove(), 2000);
    }

    /**
     * Update the image info overlay (bottom-right):
     * megapixels, resolution, file size fetched via HEAD request.
     */
    function updateImageInfo() {
        const oInfo = document.getElementById('slideshow-info');
        if (!oInfo) return;

        if (aImages.length === 0) {
            oInfo.textContent = '';
            return;
        }

        const url = aImages[currentIndex];
        const oDisplayedImg = document.getElementById('slideshow-image');

        oInfo.textContent = '';

        fetch(url, { method: 'HEAD' })
            .then(response => {
                const contentLength = response.headers.get('Content-Length');
                const fileSize = contentLength ? formatFileSize(parseInt(contentLength, 10)) : null;

                function displayInfo() {
                    const width = oDisplayedImg.naturalWidth;
                    const height = oDisplayedImg.naturalHeight;
                    const mp = width && height ? ((width * height) / 1_000_000).toFixed(1) + ' MP' : '? MP';
                    const resolution = width && height ? `${width}×${height}px` : '?×?px';
                    const size = fileSize || '?';
                    oInfo.textContent = `${mp} — ${resolution} — ${size}`;
                }

                if (oDisplayedImg.complete && oDisplayedImg.naturalWidth > 0) {
                    displayInfo();
                } else {
                    oDisplayedImg.addEventListener('load', displayInfo, { once: true });
                }
            })
            .catch(() => {
                // Fallback: show only resolution from the loaded image
                function displayResolutionOnly() {
                    const width = oDisplayedImg.naturalWidth;
                    const height = oDisplayedImg.naturalHeight;
                    if (width && height) {
                        const mp = ((width * height) / 1_000_000).toFixed(1);
                        oInfo.textContent = `${mp} MP — ${width}×${height}px`;
                    } else {
                        oInfo.textContent = '';
                    }
                }
                if (oDisplayedImg.complete && oDisplayedImg.naturalWidth > 0) {
                    displayResolutionOnly();
                } else {
                    oDisplayedImg.addEventListener('load', displayResolutionOnly, { once: true });
                }
            });
    }

    /**
     * Format bytes to human-readable file size
     */
    function formatFileSize(bytes) {
        if (bytes >= 1_048_576) return (bytes / 1_048_576).toFixed(1) + ' MB';
        if (bytes >= 1_024) return Math.round(bytes / 1_024) + ' KB';
        return bytes + ' B';
    }

    /**
     * Save the current image to the default downloads folder.
     * Automatically advances to the next image after saving.
     */
    function saveCurrentImage() {
        if (aImages.length === 0) return;

        const url = aImages[currentIndex];
        const filename = url.split('/').pop().split('?')[0] || `image_${currentIndex + 1}.jpg`;

        // Same-origin files (every archive serves its own) can be read into a
        // blob and saved without leaving the page.
        fetch(url)
            .then(response => response.blob())
            .then(blob => {
                const objectUrl = URL.createObjectURL(blob);
                const oLink = document.createElement('a');
                oLink.href = objectUrl;
                oLink.download = filename;
                oLink.style.display = 'none';
                document.body.appendChild(oLink);
                oLink.click();
                document.body.removeChild(oLink);
                URL.revokeObjectURL(objectUrl);
                showToast(`Saved: ${filename}`);
                nextImage();
            })
            .catch(() => saveAcrossOrigins(url, filename));
    }

    /**
     * Save a file the page is not allowed to read.
     *
     * 4chan keeps its images on i.4cdn.org, which sends no CORS header, so
     * fetch cannot touch them. A plain <a download> is no answer either: the
     * download attribute is ignored across origins, so the browser navigates
     * to the file instead of saving it — which is how clicking save used to
     * open the image in a tab.
     *
     * GM_download goes through Tampermonkey, which is not bound by the page's
     * origin, and writes straight to disk.
     */
    function saveAcrossOrigins(url, filename) {
        if (typeof GM_download !== 'function') {
            showToast(`Could not save ${filename}: this file is on another host`);
            return;
        }

        showToast(`Saving ${filename}…`);
        GM_download({
            url: url,
            name: filename,
            saveAs: false,
            onload: () => {
                showToast(`Saved: ${filename}`);
                nextImage();
            },
            onerror: oError => {
                const sReason = (oError && (oError.error || oError.details)) || 'download refused';
                showToast(`Could not save ${filename}: ${sReason}`);
            },
            ontimeout: () => showToast(`Could not save ${filename}: timed out`),
        });
    }

    // Create slideshow overlay
    function createSlideshowOverlay() {
        const oOverlay = document.createElement('div');
        oOverlay.id = 'slideshow-overlay';
        oOverlay.style.cssText = `
            position: fixed;
            top: 0;
            left: 0;
            width: 100%;
            height: 100%;
            background-color: #000;
            z-index: 10000;
            display: none;
            /* pan-y leaves vertical panning and pinch-zoom to the browser and
               hands horizontal gestures to the script, so a swipe is not
               fighting the page scrolling underneath. */
            touch-action: pan-y pinch-zoom;
        `;

        // Counter (top-left)
        const oCounter = document.createElement('div');
        oCounter.id = 'slideshow-counter';
        oCounter.style.cssText = `
            position: fixed;
            top: 20px;
            left: 20px;
            color: #fff;
            font-size: 18px;
            font-family: Arial, sans-serif;
            z-index: 10001;
            background-color: rgba(0, 0, 0, 0.7);
            padding: 8px 12px;
            border-radius: 4px;
        `;
        oOverlay.appendChild(oCounter);

        // Image info (bottom-right)
        const oInfo = document.createElement('div');
        oInfo.id = 'slideshow-info';
        oInfo.style.cssText = `
            position: fixed;
            bottom: 20px;
            right: 20px;
            color: #fff;
            font-size: 14px;
            font-family: Arial, sans-serif;
            z-index: 10001;
            background-color: rgba(0, 0, 0, 0.7);
            padding: 8px 12px;
            border-radius: 4px;
            pointer-events: none;
        `;
        oOverlay.appendChild(oInfo);

        // Toolbar (top-right)
        const oToolbar = document.createElement('div');
        oToolbar.id = 'slideshow-toolbar';
        oToolbar.style.cssText = `
            position: fixed;
            top: 20px;
            right: 20px;
            z-index: 10001;
            display: flex;
            gap: 10px;
        `;

        const buttonCssBase = `
            color: white;
            cursor: pointer;
            width: 40px;
            height: 40px;
            display: flex;
            align-items: center;
            justify-content: center;
            background-color: rgba(255, 255, 255, 0.1);
            border: 1px solid rgba(255, 255, 255, 0.3);
            border-radius: 4px;
            transition: background-color 0.2s;
        `;

        function createToolbarButton(id, svgContent, title, onClick) {
            const oBtn = document.createElement('div');
            oBtn.id = id;
            oBtn.innerHTML = svgContent;
            oBtn.title = title;
            oBtn.style.cssText = buttonCssBase;
            oBtn.addEventListener('mouseenter', () => { oBtn.style.backgroundColor = 'rgba(255, 255, 255, 0.2)'; });
            oBtn.addEventListener('mouseleave', () => { oBtn.style.backgroundColor = 'rgba(255, 255, 255, 0.1)'; });
            oBtn.addEventListener('click', onClick);
            return oBtn;
        }

        oToolbar.appendChild(createToolbarButton(
            'slideshow-save',
            `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>`,
            'Save image (Ctrl+↓)',
            () => saveCurrentImage()
        ));

        oToolbar.appendChild(createToolbarButton(
            'slideshow-google',
            `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"></circle><path d="m21 21-4.35-4.35"></path><text x="11" y="14" font-size="8" fill="white" text-anchor="middle" font-weight="bold">G</text></svg>`,
            'Search on Google Images',
            () => searchOnGoogle()
        ));

        oToolbar.appendChild(createToolbarButton(
            'slideshow-bing',
            `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"></circle><path d="m21 21-4.35-4.35"></path><text x="11" y="14" font-size="8" fill="white" text-anchor="middle" font-weight="bold">B</text></svg>`,
            'Search on Bing Images',
            () => searchOnBing()
        ));

        oToolbar.appendChild(createToolbarButton(
            'slideshow-yandex',
            `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect><circle cx="8.5" cy="8.5" r="1.5"></circle><polyline points="21 15 16 10 5 21"></polyline></svg>`,
            'Search on Yandex Images',
            () => searchOnYandex()
        ));

        oToolbar.appendChild(createToolbarButton(
            'slideshow-close',
            `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>`,
            'Close slideshow',
            closeSlideshow
        ));

        oOverlay.appendChild(oToolbar);

        // Image container
        const oImgContainer = document.createElement('div');
        oImgContainer.id = 'slideshow-image-container';
        oImgContainer.style.cssText = `
            position: relative;
            width: 100%;
            height: 100%;
            display: flex;
            justify-content: center;
            align-items: center;
            overflow: hidden;
        `;

        const oImg = document.createElement('img');
        oImg.id = 'slideshow-image';
        oImg.style.cssText = `
            max-width: 100%;
            max-height: 100%;
            width: auto;
            height: auto;
            object-fit: contain;
            display: block;
        `;
        oImgContainer.appendChild(oImg);

        // Centre panel: says what is happening instead of leaving the
        // browser's broken-image icon to speak for itself.
        const oStatus = document.createElement('div');
        oStatus.id = 'slideshow-status';
        oStatus.style.cssText = `
            position: absolute;
            top: 50%;
            left: 50%;
            transform: translate(-50%, -50%);
            display: none;
            flex-direction: column;
            align-items: center;
            gap: 14px;
            padding: 30px 38px;
            max-width: min(700px, 86vw);
            background: rgba(0, 0, 0, 0.72);
            border: 1px solid rgba(255, 255, 255, 0.12);
            border-radius: 12px;
            color: #fff;
            font-family: Arial, sans-serif;
            text-align: center;
            z-index: 10001;
        `;
        // Clicks inside the panel are for its link, not for the slideshow.
        oStatus.addEventListener('click', e => e.stopPropagation());
        oImgContainer.appendChild(oStatus);

        oOverlay.appendChild(oImgContainer);

        bindSwipeNavigation(oOverlay);

        document.body.appendChild(oOverlay);
    }

    // A status code alone says little, and HTTP/2 drops the reason phrase,
    // so 429 arrives with an empty statusText. These fill the gap.
    const HTTP_LABELS = {
        401: 'Authentication required',
        403: 'Forbidden \u2014 the server refused the request',
        404: 'Not found \u2014 the file is no longer on the server',
        410: 'Gone \u2014 the file was deleted',
        429: 'Rate limited \u2014 too many requests, try again in a moment',
        451: 'Removed for legal reasons',
        500: 'Server error',
        502: 'Bad gateway',
        503: 'Service unavailable',
        504: 'Gateway timeout',
    };

    /**
     * Name the reason an image would not load, as precisely as the browser
     * allows. A file served from this page's own host answers with a real
     * status. One served from elsewhere (4chan keeps its files on i.4cdn.org)
     * does not: the browser blocks the response before the script can read
     * it, and a missing file is then indistinguishable from a blocked one.
     */
    function diagnoseImage(url) {
        if (navigator.onLine === false) {
            return Promise.resolve('No network connection');
        }
        return fetch(url, { method: 'HEAD' })
            .then(oResponse => {
                const sLabel = HTTP_LABELS[oResponse.status] || oResponse.statusText;
                return 'HTTP ' + oResponse.status + (sLabel ? ' \u2014 ' + sLabel : '');
            })
            .catch(() => 'No readable answer \u2014 the file is on another host, '
                       + 'which does not let this page see the response');
    }

    function fileNameOf(url) {
        try {
            return decodeURIComponent(new URL(url).pathname.split('/').pop()) || url;
        } catch (e) {
            return url;
        }
    }

    /**
     * A failed response can sit in the browser cache, a 429 included, and a
     * retry answered from that cache would fail exactly the same way. The
     * parameter is only there to miss the cache; the canonical URL is what
     * stays in aImages, in the panel link and in the saved file name.
     */
    function cacheBustedUrl(url) {
        return url + (url.includes('?') ? '&' : '?') + 'slideshowRetry=' + Date.now();
    }

    function failedUrls() {
        return aImages.filter(url => mFailures.has(url));
    }

    // Reload just the image on screen.
    function retryCurrentImage() {
        mFailures.delete(aImages[currentIndex]);
        updateImage(true);
    }

    /**
     * Reload every image that would not load, a few at a time. The slideshow
     * stays usable throughout; only a toast reports the outcome.
     */
    function retryAllFailed() {
        if (bRetrying) {
            showToast('A retry is already running');
            return;
        }

        const aQueue = failedUrls();
        if (aQueue.length === 0) {
            showToast('No images to retry');
            return;
        }

        bRetrying = true;
        const nTotal = aQueue.length;
        let nRecovered = 0;
        let nRunning = 0;

        showToast(`Retrying ${nTotal} image${nTotal > 1 ? 's' : ''}…`);

        function finish() {
            bRetrying = false;
            showToast(nRecovered === 0
                ? `Still unavailable: ${nTotal} image${nTotal > 1 ? 's' : ''}`
                : `Recovered ${nRecovered} of ${nTotal} image${nTotal > 1 ? 's' : ''}`);

            // If the image on screen is one of the ones that came back, show
            // it rather than leaving the viewer looking at a stale panel.
            if (!mFailures.has(aImages[currentIndex])) {
                updateImage(true);
            }
        }

        function pump() {
            if (aQueue.length === 0 && nRunning === 0) {
                finish();
                return;
            }
            while (aQueue.length > 0 && nRunning < RETRY_CONCURRENCY) {
                const url = aQueue.shift();
                nRunning++;
                const oImg = new Image();
                oImg.onload = () => {
                    nRecovered++;
                    mFailures.delete(url);
                    aPreloadedImages[aImages.indexOf(url)] = oImg;
                    nRunning--;
                    pump();
                };
                oImg.onerror = () => {
                    nRunning--;
                    pump();
                };
                oImg.src = cacheBustedUrl(url);
            }
        }

        pump();
    }

    function makePanelButton(sLabel, fnClick) {
        const oButton = document.createElement('button');
        oButton.type = 'button';
        oButton.textContent = sLabel;
        oButton.style.cssText = `
            padding: 8px 16px;
            background: rgba(255, 255, 255, 0.14);
            border: 1px solid rgba(255, 255, 255, 0.3);
            border-radius: 6px;
            color: #fff;
            font-family: Arial, sans-serif;
            font-size: 14px;
            cursor: pointer;
        `;
        oButton.addEventListener('click', e => {
            e.preventDefault();
            e.stopPropagation();
            fnClick();
        });
        return oButton;
    }

    function hideStatus() {
        const oStatus = document.getElementById('slideshow-status');
        if (oStatus) oStatus.style.display = 'none';
    }

    function showLoading(url) {
        const oStatus = document.getElementById('slideshow-status');
        if (!oStatus) return;
        oStatus.innerHTML = '';

        const oSpinner = document.createElement('div');
        oSpinner.style.cssText = `
            width: 56px;
            height: 56px;
            border-radius: 50%;
            border: 5px solid rgba(255, 255, 255, 0.22);
            border-top-color: #fff;
            animation: slideshow-spin 0.8s linear infinite;
        `;

        const oTitle = document.createElement('div');
        oTitle.textContent = 'Loading\u2026';
        oTitle.style.cssText = 'font-size: 24px; font-weight: bold;';

        const oName = document.createElement('div');
        oName.textContent = fileNameOf(url);
        oName.style.cssText = 'font-size: 13px; opacity: 0.7; word-break: break-all;';

        oStatus.append(oSpinner, oTitle, oName);
        oStatus.style.display = 'flex';
    }

    function showError(url) {
        const oStatus = document.getElementById('slideshow-status');
        if (!oStatus) return;
        oStatus.innerHTML = '';

        const oIcon = document.createElement('div');
        oIcon.textContent = '\u26a0';
        oIcon.style.cssText = 'font-size: 46px; line-height: 1;';

        const oTitle = document.createElement('div');
        oTitle.textContent = 'Image unavailable';
        oTitle.style.cssText = 'font-size: 24px; font-weight: bold;';

        const oDetail = document.createElement('div');
        oDetail.textContent = 'Checking why\u2026';
        oDetail.style.cssText = 'font-size: 15px; opacity: 0.88;';

        const oLink = document.createElement('a');
        oLink.href = url;
        oLink.target = '_blank';
        oLink.rel = 'noopener';
        oLink.textContent = 'Open ' + fileNameOf(url);
        oLink.style.cssText = `
            display: inline-block;
            padding: 8px 16px;
            background: rgba(255, 255, 255, 0.14);
            border: 1px solid rgba(255, 255, 255, 0.3);
            border-radius: 6px;
            color: #fff;
            text-decoration: none;
            font-size: 14px;
            word-break: break-all;
        `;

        const oUrl = document.createElement('div');
        oUrl.textContent = url;
        oUrl.style.cssText = 'font-size: 11px; opacity: 0.55; word-break: break-all;';

        // Retry buttons. A rate limit clears on its own, so reloading is often
        // all that is needed; a deleted file simply fails again.
        const oActions = document.createElement('div');
        oActions.style.cssText = 'display: flex; gap: 10px; flex-wrap: wrap; justify-content: center;';
        oActions.appendChild(makePanelButton('Reload this image', retryCurrentImage));

        const nFailed = failedUrls().length;
        if (nFailed > 1) {
            oActions.appendChild(makePanelButton(`Reload all ${nFailed} failed`, retryAllFailed));
        }

        oStatus.append(oIcon, oTitle, oDetail, oActions, oLink, oUrl);
        oStatus.style.display = 'flex';

        // The reason is filled in once known, so the panel is useful at once
        // rather than after a round trip.
        const nToken = nLoadToken;
        diagnoseImage(url).then(sReason => {
            if (nToken === nLoadToken) oDetail.textContent = sReason;
        });
    }

    // Update displayed image. bForceReload bypasses the browser cache, which
    // is what a retry needs.
    function updateImage(bForceReload) {
        const oImg = document.getElementById('slideshow-image');
        const oCounter = document.getElementById('slideshow-counter');

        if (aImages.length === 0) return;

        const url = aImages[currentIndex];
        const nToken = ++nLoadToken;
        let bSettled = false;

        oCounter.textContent = `${currentIndex + 1} / ${aImages.length}`;

        function onLoaded() {
            if (bSettled || nToken !== nLoadToken) return;
            bSettled = true;
            mFailures.delete(url);
            oImg.style.display = 'block';
            hideStatus();
            updateImageInfo();
        }

        function onFailed() {
            if (bSettled || nToken !== nLoadToken) return;
            bSettled = true;
            // Hidden rather than left in place: an <img> with a dead src draws
            // the browser's own broken-image icon, which is what the panel is
            // there to replace.
            oImg.style.display = 'none';
            const oInfo = document.getElementById('slideshow-info');
            if (oInfo) oInfo.textContent = '';
            mFailures.set(url, null);
            showError(url);
        }

        oImg.onload = onLoaded;
        oImg.onerror = onFailed;

        oImg.style.display = 'none';
        // A swipe leaves the previous image shifted and faded; the next one
        // must not inherit that.
        oImg.style.transition = 'none';
        oImg.style.transform = 'translateX(0)';
        oImg.style.opacity = '1';
        showLoading(url);
        oImg.src = bForceReload ? cacheBustedUrl(url) : url;

        // A cached image is already decoded when src is assigned, and would
        // otherwise sit behind the spinner waiting for an event that fired
        // before the handler was attached.
        if (oImg.complete) {
            if (oImg.naturalWidth > 0) onLoaded();
            else onFailed();
        }
    }

    function nextImage() {
        currentIndex = (currentIndex + 1) % aImages.length;
        updateImage();
    }

    function previousImage() {
        currentIndex = (currentIndex - 1 + aImages.length) % aImages.length;
        updateImage();
    }

    function firstImage() {
        currentIndex = 0;
        updateImage();
    }

    function lastImage() {
        currentIndex = aImages.length - 1;
        updateImage();
    }

    // Open slideshow
    function openSlideshow() {
        aImages = getPostImages();

        if (aImages.length === 0) {
            alert('No images found in this thread');
            return;
        }

        currentIndex = 0;
        bIsOpen = true;

        const oOverlay = document.getElementById('slideshow-overlay');
        oOverlay.style.display = 'block';

        updateImage();
        preloadImages();

        document.body.style.overflow = 'hidden';
    }

    // Close slideshow
    function closeSlideshow() {
        bIsOpen = false;
        const oOverlay = document.getElementById('slideshow-overlay');
        oOverlay.style.display = 'none';
        document.body.style.overflow = '';
    }

    function searchOnGoogle() {
        if (aImages.length === 0) return;
        window.open(`https://lens.google.com/uploadbyurl?url=${encodeURIComponent(aImages[currentIndex])}`, '_blank');
    }

    function searchOnBing() {
        if (aImages.length === 0) return;
        window.open(`https://www.bing.com/images/search?view=detailv2&iss=sbi&form=SBIIDP&sbisrc=UrlPaste&q=imgurl:${encodeURIComponent(aImages[currentIndex])}`, '_blank');
    }

    function searchOnYandex() {
        if (aImages.length === 0) return;
        window.open(`https://yandex.com/images/search?rpt=imageview&url=${encodeURIComponent(aImages[currentIndex])}`, '_blank');
    }

    /**
     * Touch navigation.
     *
     * The image follows the finger while the gesture is under way, so a swipe
     * reads as dragging the picture aside rather than as a button press that
     * happens to be invisible. Letting go either completes the move or snaps
     * the image back.
     */
    function dragImageBy(nDx) {
        const oImg = document.getElementById('slideshow-image');
        if (!oImg) return;
        oImg.style.transition = 'none';
        oImg.style.transform = `translateX(${nDx}px)`;
        oImg.style.opacity = String(Math.max(0.35, 1 - Math.abs(nDx) / 600));
    }

    function releaseImage() {
        const oImg = document.getElementById('slideshow-image');
        if (!oImg) return;
        oImg.style.transition = 'transform 0.18s ease, opacity 0.18s ease';
        oImg.style.transform = 'translateX(0)';
        oImg.style.opacity = '1';
    }

    // Controls own their own touches: swiping must not steal the tap that
    // saves an image, reloads one or opens a file. The toolbar is named
    // explicitly because its buttons are <div>s carrying a click listener,
    // which no element selector would catch — and it sits along the top edge,
    // right where a thumb lands.
    //
    // The error panel's background is deliberately NOT listed: swiping past a
    // broken image has to stay possible. Its own buttons and link are real
    // <button> and <a> elements, so they are covered anyway.
    function isInteractiveTarget(oTarget) {
        return !!(oTarget && oTarget.closest
            && oTarget.closest('#slideshow-toolbar, button, a, input, textarea, select'));
    }

    function bindSwipeNavigation(oOverlay) {
        oOverlay.addEventListener('touchstart', e => {
            // More than one finger is a pinch, which belongs to the browser.
            if (!bIsOpen || e.touches.length !== 1 || isInteractiveTarget(e.target)) {
                oSwipe = null;
                return;
            }
            const oTouch = e.touches[0];
            oSwipe = { x: oTouch.clientX, y: oTouch.clientY, time: Date.now() };
        }, { passive: true });

        oOverlay.addEventListener('touchmove', e => {
            if (!oSwipe || e.touches.length !== 1) return;
            const oTouch = e.touches[0];
            const nDx = oTouch.clientX - oSwipe.x;
            const nDy = oTouch.clientY - oSwipe.y;

            // A gesture that starts off vertical is someone scrolling, not
            // someone changing image. Hand it back untouched.
            if (!oSwipe.horizontal) {
                if (Math.abs(nDx) < 10 && Math.abs(nDy) < 10) return;
                if (Math.abs(nDy) > Math.abs(nDx)) {
                    oSwipe = null;
                    return;
                }
                oSwipe.horizontal = true;
            }

            if (e.cancelable) e.preventDefault();
            dragImageBy(nDx);
        }, { passive: false });

        oOverlay.addEventListener('touchend', e => {
            if (!oSwipe) return;
            const oTouch = e.changedTouches[0];
            const nDx = oTouch.clientX - oSwipe.x;
            const nDy = oTouch.clientY - oSwipe.y;
            const nElapsed = Date.now() - oSwipe.time;
            oSwipe = null;

            releaseImage();

            const bSwipe = Math.abs(nDx) >= SWIPE_MIN_DISTANCE
                && Math.abs(nDy) <= Math.abs(nDx) * SWIPE_MAX_OFF_AXIS
                && nElapsed <= SWIPE_MAX_DURATION;

            if (!bSwipe) {
                // Not a swipe. A short, still touch near either edge moves
                // through the thread; anything longer or further in is left
                // alone, so a press or a hesitant drag does nothing.
                const bTap = Math.abs(nDx) <= TAP_MAX_TRAVEL
                    && Math.abs(nDy) <= TAP_MAX_TRAVEL
                    && nElapsed <= TAP_MAX_DURATION;
                if (!bTap) return;

                const nZone = window.innerWidth * TAP_ZONE_SHARE;
                if (oTouch.clientX <= nZone) previousImage();
                else if (oTouch.clientX >= window.innerWidth - nZone) nextImage();
                return;
            }

            // Swiping left pushes the current image away to the left, so the
            // next one arrives — the direction a paper stack would move.
            if (nDx < 0) nextImage();
            else previousImage();
        }, { passive: true });

        oOverlay.addEventListener('touchcancel', () => {
            oSwipe = null;
            releaseImage();
        }, { passive: true });
    }

    // Keyboard navigation
    document.addEventListener('keydown', (e) => {
        if (!bIsOpen) return;

        if (e.ctrlKey && e.key === 'ArrowDown') {
            e.preventDefault();
            saveCurrentImage();
            return;
        }

        switch(e.key) {
            case 'ArrowRight':
            case ' ':
                e.preventDefault();
                nextImage();
                break;
            case 'ArrowLeft':
                e.preventDefault();
                previousImage();
                break;
            case 'Home':
                e.preventDefault();
                firstImage();
                break;
            case 'End':
                e.preventDefault();
                lastImage();
                break;
            case 'Escape':
                e.preventDefault();
                closeSlideshow();
                break;
        }
    });

    // Mouse wheel navigation
    document.addEventListener('wheel', (e) => {
        if (!bIsOpen) return;
        e.preventDefault();
        if (e.deltaY > 0) {
            nextImage();
        } else if (e.deltaY < 0) {
            previousImage();
        }
    }, { passive: false });

    // The spinner is the only rule that cannot be written inline.
    function injectStyles() {
        const oStyle = document.createElement('style');
        oStyle.textContent = '@keyframes slideshow-spin { to { transform: rotate(360deg); } }';
        document.head.appendChild(oStyle);
    }

    // Initialise. An @match can be wider than the adapters, so a page none of
    // them recognises is left untouched rather than half-wired.
    if (SITE) {
        injectStyles();
        createSlideshowButton();
        createSlideshowOverlay();
    }

})();

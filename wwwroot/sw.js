'use strict';

// Deliberately narrow cache scope:
//   * the public, prerendered /resume and /projects pages (and project details
//     once visited while online);
//   * public presentation assets needed by those pages (CSS, fonts, icons);
//   * the bundled offline fallback page.
// The interactive terminal shell, Blazor framework, SignalR traffic, health
// checks, activity data, and any POST/telemetry requests are never cached.

const CACHE_VERSION = 1;
const CACHE_PREFIX = 'blazorterm-pwa-';
const CORE_CACHE = `${CACHE_PREFIX}core-v${CACHE_VERSION}`;
const PAGE_CACHE = `${CACHE_PREFIX}pages-v${CACHE_VERSION}`;
const ASSET_CACHE = `${CACHE_PREFIX}assets-v${CACHE_VERSION}`;
const CURRENT_CACHES = new Set([CORE_CACHE, PAGE_CACHE, ASSET_CACHE]);

const OFFLINE_URL = '/offline.html';
const MANIFEST_URL = '/manifest.webmanifest';
const CORE_ASSETS = [
    OFFLINE_URL,
    MANIFEST_URL,
    '/icons/icon-192.png',
    '/icons/icon-512.png',
    '/icons/icon-maskable-512.png'
];
const PRECACHE_PAGES = ['/resume', '/projects'];
const OPTIONAL_ASSETS = [
    '/app.css',
    '/BlazorTerm.styles.css',
    '/favicon.svg',
    '/favicon.ico',
    '/apple-touch-icon.png',
    '/icons/icon-180.png',
    '/fonts/jetbrains-mono-latin.woff2',
    '/fonts/jetbrains-mono-latin-ext.woff2'
];

// Fingerprinted static-asset URLs contain a hash segment such as
// /app.6cfygr68cc.css or /fonts/jetbrains-mono-latin.runbf9g1yj.woff2.
const FINGERPRINT = /\.[a-z0-9]{6,}\./i;

self.addEventListener('install', event => {
    event.waitUntil((async () => {
        const core = await caches.open(CORE_CACHE);
        await core.addAll(CORE_ASSETS);

        // Best-effort: a missing optional asset must not block installation.
        const assets = await caches.open(ASSET_CACHE);
        await Promise.allSettled(OPTIONAL_ASSETS.map(async url => {
            const response = await fetch(url, { cache: 'reload', credentials: 'same-origin' });
            if (isCacheable(response)) await assets.put(assetKey(url), response);
        }));

        // Precache the two public static pages so the offline fallback has
        // something useful to link to on the very first offline visit.
        const pages = await caches.open(PAGE_CACHE);
        await Promise.allSettled(PRECACHE_PAGES.map(async path => {
            const response = await fetch(path, { cache: 'reload', credentials: 'same-origin' });
            if (isCacheablePage(response)) await pages.put(pageKey(path), response);
        }));

        await self.skipWaiting();
    })());
});

self.addEventListener('activate', event => {
    event.waitUntil((async () => {
        const keys = await caches.keys();
        await Promise.all(keys
            .filter(key => key.startsWith(CACHE_PREFIX) && !CURRENT_CACHES.has(key))
            .map(key => caches.delete(key)));

        await self.clients.claim();
    })());
});

self.addEventListener('fetch', event => {
    const request = event.request;

    if (request.method !== 'GET' || request.headers.has('Range')) return;

    let url;
    try {
        url = new URL(request.url);
    } catch {
        return;
    }

    if (url.origin !== self.location.origin) return;

    const pathname = normalisePath(url.pathname);

    // Never touch Blazor/SignalR, framework assets, health checks, or any
    // other server endpoint. They always go straight to the network.
    if (pathname.startsWith('/_') || pathname === '/healthz' || pathname === '/sw.js' || pathname === '/pwa.js') {
        return;
    }

    if (request.mode === 'navigate') {
        event.respondWith(handleNavigation(request, pathname));
        return;
    }

    if (pathname === MANIFEST_URL) {
        event.respondWith(handleManifest(request));
        return;
    }

    if (isPublicAsset(pathname)) {
        event.respondWith(handleAsset(request, pathname));
    }
});

async function handleNavigation(request, pathname) {
    if (isPublicPage(pathname) && !new URL(request.url).search) {
        return networkFirstPage(request, pathname);
    }

    // Interactive or otherwise uncacheable navigation: online only, with the
    // bundled offline page as a graceful failure mode. Nothing is stored.
    try {
        return await fetch(request);
    } catch {
        return offlinePage();
    }
}

async function networkFirstPage(request, pathname) {
    const key = pageKey(pathname);
    let cache;

    try {
        cache = await caches.open(PAGE_CACHE);
        const response = await fetch(request);

        if (isCacheablePage(response)) {
            await cache.put(key, response.clone());
            return response;
        }

        if (response.status >= 500) {
            const cached = await cache.match(key);
            if (cached) return cached;
        }

        return response;
    } catch {
        if (!cache) cache = await caches.open(PAGE_CACHE);
        const cached = await cache.match(key);
        return cached || offlinePage();
    }
}

function handleManifest(request) {
    return caches.open(CORE_CACHE)
        .then(cache => cache.match(request))
        .then(cached => cached || fetch(request));
}

async function handleAsset(request, pathname) {
    const cache = await caches.open(ASSET_CACHE);
    const fingerprinted = FINGERPRINT.test(pathname);

    // Only exact fingerprint matches are safe before trying the network.
    if (fingerprinted) {
        const cached = await cache.match(assetKey(pathname));
        if (cached) return cached;
    }

    try {
        const response = await fetch(request);
        if (isCacheable(response)) {
            await cache.put(assetKey(pathname), response.clone());
        }
        return response;
    } catch {
        const cached = await matchAsset(cache, pathname);
        if (cached) return cached;

        // Icons are part of the core install cache rather than the asset cache.
        const core = await caches.open(CORE_CACHE);
        const coreAsset = await core.match(assetKey(pathname));
        if (coreAsset) return coreAsset;

        // A cached static page may request a stylesheet from a newer fingerprint
        // than the one bundled offline. An empty stylesheet is better than a
        // broken page; fonts and images simply fail this time.
        if (pathname.endsWith('.css')) {
            return new Response('', {
                status: 200,
                headers: { 'Content-Type': 'text/css; charset=utf-8' }
            });
        }

        return Response.error();
    }
}

async function matchAsset(cache, pathname) {
    const cached = await cache.match(assetKey(pathname));
    if (cached) return cached;

    const unversioned = unversionedAssetPath(pathname);
    if (unversioned !== pathname) {
        return cache.match(assetKey(unversioned));
    }

    return undefined;
}

async function offlinePage() {
    const cache = await caches.open(CORE_CACHE);
    const cached = await cache.match(OFFLINE_URL);
    if (cached) return cached;

    return new Response(
        '<!doctype html><html lang="en"><meta charset="utf-8">' +
        '<meta name="viewport" content="width=device-width,initial-scale=1">' +
        '<title>Offline | Tom Biddulph</title>' +
        '<body style="background:#080b0a;color:#c7cfca;font:16px/1.6 ui-monospace,monospace;margin:2rem">' +
        '<h1 style="color:#c3e88d">Offline</h1>' +
        '<p>The terminal needs a network connection. Cached resume and project pages may still be available.</p>' +
        '<p><a style="color:#82aaff" href="/resume">Resume</a> &middot; ' +
        '<a style="color:#82aaff" href="/projects">Projects</a></p></body></html>',
        { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
    );
}

function normalisePath(pathname) {
    return pathname.length > 1 && pathname.endsWith('/')
        ? pathname.slice(0, -1)
        : pathname;
}

function isPublicPage(pathname) {
    return pathname === '/resume'
        || pathname === '/projects'
        || pathname.startsWith('/projects/');
}

function isPublicAsset(pathname) {
    if (pathname.startsWith('/fonts/') || pathname.startsWith('/icons/')) return true;

    if (/^\/(?:app|BlazorTerm(?:\.styles)?)(?:\.[a-z0-9]+)?(?:\.styles)?\.css$/i.test(pathname)) return true;

    return /^\/(?:favicon|apple-touch-icon|og-card)(?:\.[a-z0-9]+)?\.(?:svg|ico|png)$/i.test(pathname);
}

function pageKey(pathname) {
    return new URL(normalisePath(pathname), self.location.origin).href;
}

function assetKey(pathname) {
    return new URL(pathname, self.location.origin).href;
}

function unversionedAssetPath(pathname) {
    return pathname
        .replace(/^\/app\.[a-z0-9]{6,}\.css$/i, '/app.css')
        .replace(/^\/BlazorTerm\.[a-z0-9]{6,}\.styles\.css$/i, '/BlazorTerm.styles.css')
        .replace(/^\/BlazorTerm\.styles\.[a-z0-9]{6,}\.css$/i, '/BlazorTerm.styles.css')
        .replace(/^(\/fonts\/[^/]+)\.[a-z0-9]{6,}\.woff2$/i, '$1.woff2')
        .replace(/^\/(favicon|apple-touch-icon|og-card)\.[a-z0-9]{6,}\.(svg|ico|png)$/i, '/$1.$2');
}

function isCacheable(response) {
    if (!response || !response.ok || response.status !== 200 || response.type !== 'basic') return false;

    const cacheControl = (response.headers.get('Cache-Control') || '').toLowerCase();
    if (cacheControl.includes('no-store') || cacheControl.includes('private')) return false;
    if (response.headers.has('Set-Cookie')) return false;

    const vary = (response.headers.get('Vary') || '').toLowerCase();
    return !vary.includes('cookie') && vary !== '*';
}

function isCacheablePage(response) {
    if (!isCacheable(response)) return false;
    const contentType = (response.headers.get('Content-Type') || '').toLowerCase();
    return contentType.includes('text/html');
}

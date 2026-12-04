// ── Morning Pride — MP Composite Crafter PWA ─────────────────────────────────
// Service Worker v12: app files cache-first and offline; Supabase calls always go to the network
// Update CACHE_NAME whenever you redeploy to force clients to refresh.

const CACHE_NAME = 'mp-crafter-v12';

// Sign-in library (pinned version), cached so the app can open offline on a licensed device.
const SUPABASE_JS = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.119.2/dist/umd/supabase.js';

const FILES_TO_CACHE = [
  './index.html',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
  './mp-logo.svg',
];

// ── Install: pre-cache all app files ─────────────────────────────────────────
self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => {
      console.log('[SW] Pre-caching app files');
      return cache.addAll(FILES_TO_CACHE)
        .then(() => cache.add(new Request(SUPABASE_JS, { mode: 'cors' })).catch(() => {}));
    }).then(() => self.skipWaiting())
  );
});

// ── Activate: clean up old caches ─────────────────────────────────────────────
self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(
        keys
          .filter(key => key !== CACHE_NAME)
          .map(key => {
            console.log('[SW] Deleting old cache:', key);
            return caches.delete(key);
          })
      )
    ).then(() => self.clients.claim())
  );
});

// ── Fetch: cache-first for the app's own files ───────────────────────────────
// Database and sign-in calls (Supabase) are never cached or answered from cache:
// they go straight to the network so license checks are always live.
self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const sameOrigin = new URL(req.url).origin === self.location.origin;
  if (!sameOrigin && req.url !== SUPABASE_JS) return;
  event.respondWith(
    caches.match(req).then(cached => {
      if (cached) return cached;
      return fetch(req).then(response => {
        const cacheable = response && response.status === 200 &&
          (sameOrigin ? response.type === 'basic' : response.ok);
        if (!cacheable) return response;
        const responseToCache = response.clone();
        caches.open(CACHE_NAME).then(cache => cache.put(req, responseToCache));
        return response;
      }).catch(() => (sameOrigin && req.mode === 'navigate') ? caches.match('./index.html') : Response.error());
    })
  );
});

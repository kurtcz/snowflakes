// Offline support. The page is fetched network-first so a new build shows up as
// soon as there is a connection. Vite's hashed assets and the pregrown pictures
// (named by a hash of what they show) never change under a given URL, so they
// are served cache-first. The icons and the manifest keep their names when they
// change: they are served from the cache at once and fetched again behind it,
// so a new icon shows on the next visit. (Served cache-first, the icons that
// replaced the first ones on 9 December never reached a browser that had the
// site, except for one Shift-reload at a time.) Registered only in production
// builds (see main.ts).

// v3: drops v2, which still holds the first icons.
const CACHE = 'snowflakes-v3';
const scope = new URL(self.registration.scope);
const shell = ['./', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png', 'icons/favicon-32.png'];

/** Asset URLs (script, stylesheet, preloads) that a version of index.html refers to. */
const assetsOf = (html) =>
  [...html.matchAll(/(?:src|href)="([^"]+)"/g)]
    .map((m) => new URL(m[1], scope).href)
    .filter((u) => u.startsWith(scope.href + 'assets/'));

async function cachePage(response) {
  const cache = await caches.open(CACHE);
  const html = await response.clone().text();
  const assets = assetsOf(html);
  await cache.addAll(assets);
  await cache.put(scope.href, response);
  // Drop assets of older builds.
  const keep = new Set(assets);
  for (const req of await cache.keys()) {
    if (req.url.startsWith(scope.href + 'assets/') && !keep.has(req.url)) await cache.delete(req);
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      await cache.addAll(shell.slice(1).map((p) => new URL(p, scope).href));
      await cachePage(await fetch(scope.href, { cache: 'no-cache' }));
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) if (key !== CACHE) await caches.delete(key);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || !req.url.startsWith(scope.origin)) return;

  if (req.mode === 'navigate') {
    event.respondWith(
      (async () => {
        try {
          const response = await fetch(req);
          if (response.ok && new URL(req.url).pathname === scope.pathname) {
            event.waitUntil(cachePage(response.clone()));
          }
          return response;
        } catch {
          return (await caches.match(scope.href, { ignoreVary: true })) ?? Response.error();
        }
      })(),
    );
    return;
  }

  // Fetch and keep a copy. Not an HTML page under any other name: a file the
  // site doesn't have (/favicon.ico) comes back as index.html, with a 200.
  const fetchAndKeep = async () => {
    const response = await fetch(req, { cache: 'no-cache' });
    const html = (response.headers.get('content-type') ?? '').startsWith('text/html');
    if (response.ok && !html && req.url.startsWith(scope.href)) {
      const cache = await caches.open(CACHE);
      await cache.put(req, response.clone());
    }
    return response;
  };
  const path = new URL(req.url).pathname;
  const renamed = path === scope.pathname + 'manifest.webmanifest' || path.startsWith(scope.pathname + 'icons/');

  event.respondWith(
    (async () => {
      const hit = await caches.match(req, { ignoreSearch: true, ignoreVary: true });
      if (hit && renamed) {
        event.waitUntil(fetchAndKeep().catch(() => {}));
        return hit;
      }
      return hit ?? fetchAndKeep();
    })(),
  );
});

/* SoundShelf service worker: offline app shell + cached static assets.
   Audiobook audio is streamed from Google Drive, so cross-origin and
   range requests are left completely untouched. */
const VERSION = "soundshelf-v1";
const SHELL_CACHE = `${VERSION}-shell`;
const ASSET_CACHE = `${VERSION}-assets`;

const SHELL_URLS = [
  "/",
  "/manifest.webmanifest",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/maskable-512.png",
  "/icons/apple-touch-icon.png",
];

const OFFLINE_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="#0b0b0f">
<title>SoundShelf — Offline</title>
<style>
  html,body{height:100%}
  body{margin:0;display:grid;place-items:center;padding:24px;text-align:center;
    background:radial-gradient(900px 500px at 12% -10%,rgba(232,163,61,.08),transparent 65%),#0a0a0d;
    color:#f4f0e8;font:15px/1.5 ui-sans-serif,-apple-system,"Segoe UI",Roboto,sans-serif}
  h1{margin:0 0 8px;font-size:20px;letter-spacing:-.01em}
  p{margin:0;color:#a4a1a8;max-width:32ch}
</style></head>
<body><div><h1>You're offline</h1>
<p>SoundShelf needs a connection the first time it loads. Reconnect and open it again.</p></div></body></html>`;

async function precache(cache, url) {
  try {
    const response = await fetch(new Request(url, { cache: "reload" }));
    if (response.ok) await cache.put(url, response);
    return response;
  } catch {
    /* a missing optional file must not fail the install */
    return null;
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const shell = await caches.open(SHELL_CACHE);
      const assets = await caches.open(ASSET_CACHE);

      await Promise.all(
        SHELL_URLS.filter((url) => url !== "/").map((url) => precache(shell, url)),
      );

      // Cache the app shell and the hashed bundle it references so the very
      // first offline launch still has the whole app, not just the HTML.
      const page = await precache(shell, "/");
      if (page) {
        const html = await page.clone().text();
        const urls = new Set(
          Array.from(html.matchAll(/(?:href|src)="(\/assets\/[^"]+)"/g), (match) => match[1]),
        );
        await Promise.all(Array.from(urls, (url) => precache(assets, url)));
      }

      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key !== SHELL_CACHE && key !== ASSET_CACHE)
          .map((key) => caches.delete(key)),
      );
      await self.clients.claim();
    })(),
  );
});

async function networkFirstNavigation(request) {
  const cache = await caches.open(SHELL_CACHE);
  try {
    const response = await fetch(request);
    if (response.ok) {
      const copy = response.clone();
      await cache.put("/", copy);
    }
    return response;
  } catch {
    const cached = (await cache.match(request)) || (await cache.match("/"));
    if (cached) return cached;
    return new Response(OFFLINE_HTML, {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  }
}

async function cacheFirst(request) {
  const cache = await caches.open(ASSET_CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok && response.type === "basic") {
    await cache.put(request, response.clone());
  }
  return response;
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  // Drive / Google APIs and any other origin: never intercepted.
  if (url.origin !== self.location.origin) return;
  // Byte ranges (audio seeking) must reach the network.
  if (request.headers.has("range")) return;
  if (request.destination === "audio" || request.destination === "video") return;

  if (request.mode === "navigate") {
    event.respondWith(networkFirstNavigation(request));
    return;
  }

  const cacheable =
    url.pathname.startsWith("/assets/") ||
    ["style", "script", "font", "image", "manifest"].includes(request.destination);
  if (cacheable) event.respondWith(cacheFirst(request));
});

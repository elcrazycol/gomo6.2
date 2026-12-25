/// <reference lib="webworker" />
import { precacheAndRoute, cleanupOutdatedCaches, matchPrecache } from "workbox-precaching";
import { registerRoute, NavigationRoute } from "workbox-routing";
import { NetworkFirst, CacheFirst, StaleWhileRevalidate } from "workbox-strategies";
import { ExpirationPlugin } from "workbox-expiration";

declare let self: ServiceWorkerGlobalScope;

// Precache the app shell (js/css/html). __WB_MANIFEST is injected by
// vite-plugin-pwa during the build.
precacheAndRoute(self.__WB_MANIFEST);
cleanupOutdatedCaches();

// ── Auto-update on deploy ──────────────────────────────────────────────
// vite-plugin-pwa's injectManifest strategy does NOT add these automatically.
// Without them a freshly deployed SW sits in the browser's "waiting" state
// until every tab/window of the site is closed — open tabs and installed
// PWAs would run the old build indefinitely. skipWaiting() activates the new
// SW as soon as its precache finishes; clients.claim() takes control of
// already-open pages, which fires controllerchange in the app and triggers
// the reload toast in main.tsx.
self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    // Drop the pre-fix public-api cache: it could hold stale emoji lists/packs.
    await caches.delete("public-api-v1").catch(() => false);
    await self.clients.claim();
  })());
});

// SPA navigation fallback. The comment in the original generateSW config was
// load-bearing: serving index.html for /api/* and /oauth/* (which Caddy proxies
// to the Go backend) returns the SPA's own 404 page. Reproduced as a
// NavigationRoute denylist so those routes never fall back to the shell.
registerRoute(
  new NavigationRoute(async ({ request }) => {
    // Prefer the network; fall back to the precached index.html when offline
    // and the URL is not backend-routed.
    try {
      const response = await fetch(request);
      if (response && response.status === 200) {
        return response;
      }
    } catch {
      // offline — fall through to the cached shell
    }
    // `matchPrecache` resolves the revisioned precache entry; a raw
    // `cache.match("index.html")` misses it (the stored URL carries
    // `?__WB_REVISION__`), which left the app with a blank screen offline.
    const cached =
      (await matchPrecache("/index.html")) ?? (await matchPrecache("index.html"));
    if (cached) return cached;
    return Response.error();
  }, {
    denylist: [/^\/api\//, /^\/oauth\//],
  })
);

// ── Range requests are never intercepted ────────────────────────────────
// Video/audio seeking issues `Range` requests. Intercepting them at all (even
// with NetworkOnly) breaks playback in Firefox: `fetch(event.request)` rejects
// for Range requests and the media element fails with the console error
// "ServiceWorker перехватил запрос и столкнулся с неожиданной ошибкой".
// Leaving them unmatched makes the browser perform the request natively, so
// every cache route below explicitly excludes requests carrying a Range header.

// Messenger conversation list: NetworkFirst with a tiny single-entry cache
// (decrypted previews are privacy-sensitive, never persisted beyond 5 min).
registerRoute(
  /^https?:\/\/.*\/api\/v1\/messenger\/conversations$/,
  new NetworkFirst({
    cacheName: "messenger-conversations",
    networkTimeoutSeconds: 3,
    plugins: [
      {
        cacheWillUpdate: async ({ response }) =>
          response && response.status === 200 ? response : null,
      },
    ],
  })
);

// Public read-only API: identical for every viewer, so it is safe to serve
// from cache on a slow connection while the network refreshes it in the
// background (stale-while-revalidate). Only truly viewer-independent,
// rarely-mutating routes are matched. Emoji endpoints (custom_emojis,
// emoji_packs) are deliberately excluded: authors mutate them from the editor
// and StaleWhileRevalidate kept serving the pre-edit list/image for one more
// request after every save/delete (the "old emojis never disappear" bug).
// Boards/threads/posts/search are privacy-filtered per viewer, and profiles/
// users/messenger/notifications/feed/wall/likes//api/rpc are per-user — the SW
// cache key carries no viewer identity, so those must never be served from it.
// The cache is tiny (100 entries, 10 min) so it can't grow unbounded.
const PUBLIC_API_GET_PATTERN = /^\/api\/v1\/(invites|translations)(\/|\?|$)/;

registerRoute(
  ({ url, request }) =>
    request.method === "GET" &&
    !request.headers.has("range") &&
    PUBLIC_API_GET_PATTERN.test(url.pathname),
  new StaleWhileRevalidate({
    cacheName: "public-api-v2",
    plugins: [
      new ExpirationPlugin({
        maxEntries: 100,
        maxAgeSeconds: 10 * 60,
      }),
      {
        cacheWillUpdate: async ({ response }) =>
          response && response.status === 200 ? response : null,
      },
    ],
  })
);

// Public storage buckets only (negative lookahead excludes the privacy-gated
// uploads/wall buckets). CacheFirst keeps public avatars/post-images fast.
registerRoute(
  // Public storage buckets only. stories/ is as private as uploads/ and
  // wall/: a story has a per-viewer audience, and CacheFirst would keep the
  // bytes after the story is deleted or its audience changes. Range requests
  // (video/audio seeking) are deliberately excluded — see above.
  ({ url, request }) =>
    !request.headers.has("range") &&
    /^https?:\/\/.*\/storage\/v1\/object\/(?!uploads\/|wall\/|stories\/)/.test(url.href),
  new CacheFirst({
    cacheName: "storage-objects-v2",
    plugins: [
      {
        cacheWillUpdate: async ({ response }) =>
          response && response.status === 200 ? response : null,
      },
    ],
  })
);

// ── Push notifications ─────────────────────────────────────────────────────
// Payload comes from the backend (webpush) as JSON:
//   { title, body, icon?, badge?, url, data? }
const DEFAULT_ICON = "/pwa-192x192.png";

self.addEventListener("push", (event) => {
  let payload: {
    title?: string;
    body?: string;
    icon?: string;
    badge?: string;
    url?: string;
    data?: unknown;
  } = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    // non-JSON payload — show a generic notification
  }

  const title = payload.title || "gomo6";
  const options: NotificationOptions = {
    body: payload.body || "",
    icon: payload.icon || DEFAULT_ICON,
    badge: payload.badge || DEFAULT_ICON,
    data: { url: payload.url || "/notify", notification: payload.data },
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || "/notify";
  event.waitUntil(
    (async () => {
      const allClients = await self.clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      });
      for (const client of allClients) {
        if ("focus" in client) {
          await client.navigate(url);
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(url);
      }
      return undefined;
    })()
  );
});

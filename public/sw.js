/* MrSheetsCollector service worker: keeps the app shell available offline.
 * Google data is cached by the app itself (IndexedDB); /api/* is never cached. */
const CACHE = "mrsheets-shell-v4";
/** Product photos (Drive) already seen, so they still show with no internet. */
const PHOTO_CACHE = "mrsheets-photos-v1";
const MAX_PHOTOS = 1500;
/** The browser text reader: kept so a photo can be read with no internet. */
const OCR_FILES = [
  "/tesseract/worker.min.js",
  "/tesseract/lang/spa.traineddata",
  "/tesseract/lang/eng.traineddata",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((c) => c.addAll(["/"]).then(() => c.addAll(OCR_FILES).catch(() => undefined)))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k !== PHOTO_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);

  // Never intercept or cache /api/* routes (including direct address-bar navigations).
  if (url.origin === self.location.origin && url.pathname.startsWith("/api/")) {
    return;
  }

  // Page loads: network first, the cached shell when offline.
  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const ctype = (res.headers.get("content-type") || "").toLowerCase();
          if (res.ok && ctype.includes("text/html")) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put("/", copy));
          }
          return res;
        })
        .catch(() => caches.match("/"))
    );
    return;
  }

  // Drive photos: from the internet when there is, the saved copy when not
  // (the same photo at another size will do).
  if (url.hostname === "lh3.googleusercontent.com" && url.pathname.startsWith("/d/")) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok || res.type === "opaque") {
            const copy = res.clone();
            caches.open(PHOTO_CACHE).then(async (c) => {
              await c.put(req, copy);
              const keys = await c.keys();
              for (const k of keys.slice(0, Math.max(0, keys.length - MAX_PHOTOS))) await c.delete(k);
            });
          }
          return res;
        })
        .catch(async () => {
          const c = await caches.open(PHOTO_CACHE);
          const hit = await c.match(req);
          if (hit) return hit;
          const id = url.pathname.split("=")[0];
          for (const k of await c.keys()) {
            if (new URL(k.url).pathname.split("=")[0] === id) return c.match(k);
          }
          return Response.error();
        })
    );
    return;
  }

  // Google Fonts: cache successful responses only.
  if (url.hostname === "fonts.googleapis.com" || url.hostname === "fonts.gstatic.com") {
    event.respondWith(
      caches.match(req).then(
        (hit) =>
          hit ||
          fetch(req).then((res) => {
            if (res.ok) {
              const copy = res.clone();
              caches.open(CACHE).then((c) => c.put(req, copy));
            }
            return res;
          })
      )
    );
    return;
  }

  // Own static files (JS, CSS, images): cached copy right away, refreshed in the background.
  if (url.origin === self.location.origin) {
    event.respondWith(
      caches.match(req).then((hit) => {
        const network = fetch(req)
          .then((res) => {
            if (res.ok) {
              const copy = res.clone();
              caches.open(CACHE).then((c) => c.put(req, copy));
            }
            return res;
          })
          .catch(() => hit);
        return hit || network;
      })
    );
  }
});

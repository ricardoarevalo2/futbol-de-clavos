/* ==========================================================================
   Futbolito de Clavos — Service Worker liviano para PWA
   - Nunca intercepta Firebase, APIs externas ni peticiones distintas de GET
   - HTML / CSS / JS locales: network-first con respaldo en caché
   - Imágenes y audio locales: cache-first con actualización en segundo plano
   ========================================================================== */

const CACHE_NAME = "futbol-clavos-v95";

const CORE_ASSETS = [
  "./",
  "./index.html",
  "./styles.css",
  "./manifest.json",
  "./img/icon-192.png",
  "./img/icon-512.png",
  "./firebase-config.js",
  "./js/main.js",
  "./js/physics.js",
  "./js/renderer.js",
  "./js/audio.js",
  "./js/ai.js",
  "./js/multiplayer.js"
];

const MEDIA_ASSETS = [
  "./img/logo.png",
  "./audio/musica.mp3"
];

const MEDIA_EXT_RE = /\.(png|jpe?g|webp|svg|ico|mp3|ogg|wav)$/i;
const BYPASS_URL_RE = /firebase|googleapis|gstatic|\/__\/|socket/i;

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      await cache.addAll(CORE_ASSETS);
      // Pre-cachear multimedia pesada sin bloquear ni hacer fallar la instalación en conexiones lentas
      await Promise.allSettled(MEDIA_ASSETS.map((url) => cache.add(url)));
    })
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  let url;
  try {
    url = new URL(request.url);
  } catch (_) {
    return;
  }

  // Cache-first únicamente para Three.js CDN (soporte offline para IA y 2 jugadores local)
  if (url.href.startsWith("https://unpkg.com/three@0.160.0/")) {
    event.respondWith(
      caches.match(request).then((cached) => {
        if (cached) return cached;
        return fetch(request).then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => {});
          }
          return res;
        });
      })
    );
    return;
  }

  // Nunca interceptar otras peticiones cross-origin (Firebase, Google Fonts, etc.)
  if (url.origin !== self.location.origin) return;
  if (BYPASS_URL_RE.test(url.href)) return;

  // Imágenes y audio locales: cache-first con refresco silencioso en segundo plano
  if (MEDIA_EXT_RE.test(url.pathname)) {
    event.respondWith(
      caches.match(request, { ignoreSearch: true }).then((cached) => {
        const networkFetch = fetch(request)
          .then((res) => {
            if (res && res.ok && res.type === "basic") {
              const copy = res.clone();
              caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => {});
            }
            return res;
          })
          .catch(() => cached);

        if (cached) {
          event.waitUntil(networkFetch);
          return cached;
        }
        return networkFetch;
      })
    );
    return;
  }

  // HTML, CSS, JS y JSON locales: network-first con respaldo en caché para actualizaciones inmediatas
  event.respondWith(
    fetch(request)
      .then((res) => {
        if (res && res.ok && res.type === "basic") {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => {});
        }
        return res;
      })
      .catch(async () => {
        const cached = await caches.match(request, { ignoreSearch: true });
        if (cached) return cached;
        if (request.mode === "navigate") {
          return caches.match("./index.html");
        }
        return new Response("", { status: 504, statusText: "Offline" });
      })
  );
});

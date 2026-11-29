/* AeronavHAHO Service Worker - Supporto Offline, Tile Mappe Locali & NOAA GFS */
const CACHE_NAME = 'aeronavhaho-noaa-v3';
const TILE_CACHE_NAME = 'aeronavhaho-tiles-v1';
const MAX_TILES = 5000;
const STATIC_ASSETS = [
  './',
  './index.html',
  './nav.html',
  './mgrs-core.js',
  './custom-maps.js',
  './noaa-wind.js',
  './team-client.js',
  './manifest.json',
  './icon-192.svg'
];
// Leaflet e' caricato da unpkg senza CORS: lo salviamo come risposta opaca per farlo partire anche offline
const LEAFLET_ASSETS = [
  'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js',
  'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css'
];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.all([
        ...STATIC_ASSETS.map((u) => cache.add(u).catch(() => {})),
        ...LEAFLET_ASSETS.map((u) => cache.add(new Request(u, { mode: 'no-cors' })).catch(() => {}))
      ])
    )
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME && key !== TILE_CACHE_NAME)
          .map((key) => caches.delete(key))
      )
    ).then(() => self.clients.claim())
  );
});

// Cache-First generico (risorse con versione fissa, es. Leaflet su unpkg)
async function cacheFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(request, { ignoreVary: true });
  if (hit) return hit;
  const response = await fetch(request);
  if (response && (response.status === 200 || response.type === 'opaque')) {
    cache.put(request, response.clone()).catch(() => {});
  }
  return response;
}

// Tasselli di mappa (OSM, Esri, EOX, NASA GIBS e mappe personalizzate MOBAC):
// Cache-First con salvataggio automatico. Si prova prima una richiesta CORS (risposta verificabile,
// occupa poco spazio); se il server non la consente si ripiega sulla risposta opaca normale.
let tilePuts = 0;

async function trimTiles(cache) {
  const keys = await cache.keys();
  const extra = keys.length - MAX_TILES;
  for (let i = 0; i < extra; i++) await cache.delete(keys[i]);
}

async function handleTile(event) {
  const request = event.request;
  const cache = await caches.open(TILE_CACHE_NAME);
  const hit = await cache.match(request.url, { ignoreVary: true });
  if (hit) return hit;

  let response = null;
  try {
    if (request.mode === 'cors') {
      response = await fetch(request);
    } else {
      try {
        const r = await fetch(request.url, {
          mode: 'cors',
          credentials: 'omit',
          referrer: request.referrer,
          referrerPolicy: request.referrerPolicy
        });
        if (!r.ok) return r;
        response = r;
      } catch (e) {
        response = await fetch(request);
      }
    }
  } catch (e) {
    return Response.error();
  }

  if (response && (response.ok || response.type === 'opaque')) {
    const put = cache.put(request.url, response.clone())
      .then(() => (++tilePuts % 50 === 0 ? trimTiles(cache) : null))
      .catch(() => {});
    event.waitUntil(put);
  }
  return response;
}

function isTileRequest(request, url) {
  if (url.origin === self.location.origin) return false;
  return request.destination === 'image' ||
    url.hostname === 'tiles.maps.eox.at' ||
    url.hostname === 'gibs.earthdata.nasa.gov';
}

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);

  // Leaflet (JS, CSS e immagini dei controlli): Cache-First
  if (url.hostname === 'unpkg.com') {
    event.respondWith(cacheFirst(event.request, CACHE_NAME).catch(() => Response.error()));
    return;
  }

  if (isTileRequest(event.request, url)) {
    event.respondWith(handleTile(event));
    return;
  }

  // Strategia Network-First per i bollettini NOAA GFS:
  // Scarica sempre i dati aggiornati se c'e' rete, altrimenti usa l'ultimo bollettino in cache
  if (url.hostname === 'api.open-meteo.com' && url.pathname.includes('/gfs')) {
    event.respondWith(
      fetch(event.request)
        .then((response) => {
          if (response.status === 200) {
            const clone = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
          }
          return response;
        })
        .catch(() => caches.match(event.request))
    );
    return;
  }

  // Strategia Network-First anche per i file della PWA per aggiornamenti automatici
  event.respondWith(
    fetch(event.request, { cache: 'no-cache' })
      .then((response) => {
        if (response.status === 200) {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
        }
        return response;
      })
      .catch(() => caches.match(event.request))
  );
});

/* GM City 서비스워커 (scope: 이 파일이 있는 /gm-city/ 디렉터리)
 * - 내비게이션: network-first, 실패 시 캐시된 같은 페이지 → index.html (오프라인 실행)
 * - data/ (월드 데이터): 앱이 내용 해시를 붙인 URL(world.gmc?h=…)로 요청하므로 URL 하나가 배포 하나의 파일이다.
 *   network-first 이고, 오프라인 대체는 같은 URL(같은 해시)만 쓴다 — 다른 배포의 파일과 섞이지 않는다.
 *   받은 내용의 SHA-256 이 URL 의 해시와 같을 때만 캐시하고(GitHub Pages 는 쿼리를 무시하므로 같은 URL 로
 *   다른 배포의 파일이 올 수 있다 — 그때 기존의 올바른 캐시를 덮어쓰지 않는다), 그 뒤 같은 파일의 다른 버전은 지운다.
 *   해시 없는 data/ 요청은 캐시하지 않는다. 용량이 커서 프리캐시하지 않고 런타임 캐시에만 둔다.
 *   (앱 쪽에서도 src/data/loader.ts 가 받은 내용을 같은 해시로 검사한다)
 * - 그 밖의 같은 출처 정적 자산(GET): stale-while-revalidate
 * - 페이지가 첫 로드에 받은 같은 출처 자원 목록(CACHE_URLS 메시지)을 받아 캐시에 채운다.
 *   (해시된 번들은 빌드마다 이름이 바뀌어 프리캐시 목록에 고정할 수 없고, 첫 로드는 SW 제어 전에 끝나므로)
 * - 캐시 쓰기는 event.waitUntil 로 이벤트 수명 안에서 끝낸다.
 * - 배포 구조가 바뀌면 CACHE_VERSION 을 올려 이전 캐시를 정리한다.
 */
const CACHE_VERSION = 'v2'; // v2: data/ 를 해시 붙은 URL 로 캐시(이전의 해시 없는 data/ 캐시 정리)
const CACHE_PREFIX = 'gm-city-';
const CACHE_NAME = CACHE_PREFIX + CACHE_VERSION;
const SCOPE_PATH = new URL('./', self.location).pathname;
const PRECACHE = [
  './',
  './index.html',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png'
];
const DATA_PATH = SCOPE_PATH + 'data/';

// 프리캐시한 HTML이 참조하는 빌드 산출물(assets/ 아래 해시된 JS·CSS)도 함께 받아 둔다.
function precacheReferencedAssets(cache) {
  const pages = PRECACHE.filter((path) => path.endsWith('.html'));
  return Promise.all(pages.map((page) => cache.match(page)
    .then((response) => (response ? response.text() : ''))
    .then((html) => {
      const assets = new Set();
      for (const match of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
        const url = new URL(match[1], new URL(page, self.location));
        if (url.origin === self.location.origin && url.pathname.startsWith(SCOPE_PATH + 'assets/')) {
          assets.add(url.href);
        }
      }
      return cache.addAll([...assets]);
    })));
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE).then(() => precacheReferencedAssets(cache)))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

function isDataUrl(url) {
  return new URL(url).pathname.startsWith(DATA_PATH);
}

// 응답 내용의 SHA-256(16진수)이 URL 의 ?h= 로 시작하는지 확인한다.
function matchesUrlHash(url, response) {
  const expected = new URL(url).searchParams.get('h');
  if (!expected) return Promise.resolve(false);
  return response.clone().arrayBuffer()
    .then((buf) => crypto.subtle.digest('SHA-256', buf))
    .then((digest) => Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('').startsWith(expected));
}

// 같은 파일의 캐시 교체(넣기 → 다른 버전 지우기)를 파일 경로별로 한 번에 하나씩 한다.
// 두 버전의 교체가 겹치면 서로의 항목을 지워 둘 다 사라질 수 있기 때문이다(나중에 끝난 쪽이 남는다).
const dataLocks = new Map();
function withDataLock(pathname, task) {
  const run = (dataLocks.get(pathname) || Promise.resolve()).then(task);
  const tail = run.catch(() => {});
  dataLocks.set(pathname, tail);
  tail.then(() => { if (dataLocks.get(pathname) === tail) dataLocks.delete(pathname); });
  return run;
}

// data/ 파일 한 버전을 캐시에 넣고, 같은 파일의 다른 버전(쿼리가 다른 항목)은 지운다.
// 내용이 URL 의 해시와 다르면(다른 배포의 파일) 아무것도 바꾸지 않는다.
function putData(cache, url, response) {
  const target = new URL(url);
  return matchesUrlHash(url, response).then((ok) => (!ok ? undefined : withDataLock(target.pathname, () => cache.put(url, response)
    .then(() => cache.keys())
    .then((keys) => Promise.all(keys
      .filter((key) => {
        const u = new URL(key.url);
        return u.pathname === target.pathname && u.search !== target.search;
      })
      .map((key) => cache.delete(key)))))));
}

function cachePut(request, response) {
  if (!response || !response.ok) return Promise.resolve();
  const copy = response.clone();
  return caches.open(CACHE_NAME).then((cache) => (isDataUrl(request.url)
    ? putData(cache, request.url, copy)
    : cache.put(request, copy)));
}

// 네트워크 우선. 응답이 오면 캐시 갱신을 이벤트 수명에 묶고, 실패하면 캐시(→ fallback)로 응답한다.
// 내비게이션만 쿼리를 무시하고 찾는다. data/ 는 해시 쿼리까지 같은 항목만 쓴다.
function networkFirst(event, fallbackUrl) {
  const { request } = event;
  const network = fetch(request);
  event.waitUntil(network.then((response) => cachePut(request, response)).catch(() => {}));
  return network.catch(() => caches.match(request, { ignoreSearch: request.mode === 'navigate' })
    .then((cached) => cached || (fallbackUrl ? caches.match(fallbackUrl) : undefined))
    .then((cached) => cached || Response.error()));
}

// 캐시가 있으면 즉시 응답하고, 백그라운드 갱신은 event.waitUntil 로 끝까지 수행한다.
function staleWhileRevalidate(event) {
  const { request } = event;
  const network = fetch(request);
  event.waitUntil(network.then((response) => cachePut(request, response)).catch(() => {}));
  return caches.match(request)
    .then((cached) => cached || network.catch(() => Response.error()));
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    event.respondWith(networkFirst(event, './index.html'));
    return;
  }

  if (url.pathname.startsWith(DATA_PATH)) {
    event.respondWith(networkFirst(event));
    return;
  }

  event.respondWith(staleWhileRevalidate(event));
});

// 페이지가 보낸 자원 목록 중 이 scope 안의 같은 출처 URL을, 아직 캐시에 없으면 받아 둔다.
self.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || data.type !== 'CACHE_URLS' || !Array.isArray(data.urls)) return;
  const urls = [];
  for (const raw of data.urls) {
    try {
      const url = new URL(raw, self.location);
      if (url.origin === self.location.origin && url.pathname.startsWith(SCOPE_PATH)) {
        url.hash = '';
        urls.push(url.href);
      }
    } catch {
      // 잘못된 URL은 건너뛴다.
    }
  }
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => Promise.all(
    [...new Set(urls)].map((url) => cache.match(url).then((hit) => hit || fetch(url)
      .then((response) => {
        if (!response.ok) return undefined;
        return isDataUrl(url) ? putData(cache, url, response) : cache.put(url, response);
      })
      .catch(() => {})))
  )));
});

// 산불조심 오프라인 지원: 앱 화면은 캐시, 날씨는 항상 네트워크
const V = 'sanbul-v13';
const SHELL = ['./', 'index.html', 'app.js', 'manifest.webmanifest', 'sigungu.json', 'emd.json', 'phones.json', 'vendor/leaflet/leaflet.js', 'vendor/leaflet/leaflet.css', 'icons/icon-192.png', 'icons/icon-512.png'];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(V).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== V).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || /(open-meteo|bigdatacloud|nominatim|overpass|tile\.|kakao|daumcdn)/.test(u.hostname)) return;
  if (e.request.mode === 'navigate') {
    // 화면: 새 버전 우선, 오프라인이면 캐시
    e.respondWith(fetch(e.request).then(r => { const c = r.clone(); caches.open(V).then(x => x.put('index.html', c)); return r; })
      .catch(() => caches.match('index.html')));
    return;
  }
  // 아이콘·글꼴 등: 캐시 우선, 없으면 받아서 저장
  e.respondWith(caches.match(e.request).then(hit => hit || fetch(e.request).then(r => {
    if (r.ok || r.type === 'opaque') { const c = r.clone(); caches.open(V).then(x => x.put(e.request, c)); }
    return r;
  })));
});

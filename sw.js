// 가계부 오프라인 캐시: 화면 파일을 폰에 저장해서 인터넷이 약해도 바로 열리게 함
const CACHE = 'cashbook-shell-v2';
const OCR = 'cashbook-ocr'; // 글자 인식 프로그램 (업데이트해도 남김)
const isOcr = u => u.hostname === 'cdn.jsdelivr.net' && /tesseract/.test(u.pathname);
const SHELL = ['./', './index.html', './manifest.webmanifest', './icon-192.png', './apple-touch-icon.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE && k !== OCR).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

const isLib = u => (u.hostname === 'www.gstatic.com' && u.pathname.startsWith('/firebasejs/')) || u.hostname === 'cdn.jsdelivr.net' || u.hostname === 'cdn.sheetjs.com';
const timeout = (ms) => new Promise(r => setTimeout(() => r(null), ms));

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const same = url.origin === self.location.origin;
  if (!same && !isLib(url)) return; // 로그인·데이터(Firebase) 요청은 건드리지 않음
  if (same && url.pathname.endsWith('/version.json')) return; // 버전 확인은 항상 인터넷에서
  e.respondWith((async () => {
    const c = await caches.open(isOcr(url) ? OCR : CACHE);
    const net = fetch(req).then(res => { if (res && (res.ok || res.type === 'opaque')) c.put(req, res.clone()); return res; }).catch(() => null);
    if (req.mode === 'navigate') {
      // 첫 화면: 인터넷이 되면 새 버전, 1.5초 넘게 걸리면 저장된 화면
      const r = await Promise.race([net, timeout(1500)]);
      if (r) return r;
      const hit = (await c.match(req)) || (await c.match('./index.html')) || (await c.match('./'));
      if (hit) { e.waitUntil(net); return hit; }
      return (await net) || Response.error();
    }
    // 그 밖의 파일: 저장된 걸 먼저 쓰고 뒤에서 새로 받아둠 (파일 이름에 버전이 붙어 있어 업데이트는 그대로 반영됨)
    const hit = await c.match(req);
    if (hit) { e.waitUntil(net); return hit; }
    return (await net) || Response.error();
  })());
});

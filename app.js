import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-app.js';
import { getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect, getRedirectResult, onAuthStateChanged, signOut } from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js';
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager,
  collection, doc, onSnapshot, setDoc, deleteDoc, writeBatch, runTransaction,
  query, where, documentId, getDocsFromCache, getDocsFromServer,
} from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js';
import * as C from './core.js?v=47';
import { CARD_PRESETS, presetFor, upgradePresets, presetFields } from './presets.js?v=47';

const { won, esc, pad, rid } = C;

const firebaseConfig = {
  apiKey: 'AIzaSyAjQga59KIibSiMMgXoE0i02sIGH2NT6iY',
  authDomain: 'cashbook-e401b.firebaseapp.com',
  projectId: 'cashbook-e401b',
  storageBucket: 'cashbook-e401b.firebasestorage.app',
  messagingSenderId: '323849735404',
  appId: '1:323849735404:web:a304be50c3917fb63ce9c9',
};

const fb = initializeApp(firebaseConfig);
const auth = getAuth(fb);
let db;
try {
  db = initializeFirestore(fb, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }), ignoreUndefinedProperties: true });
} catch {
  db = initializeFirestore(fb, { ignoreUndefinedProperties: true });
}

// ---------------- 상태 ----------------
const S = {
  user: null,
  cfg: null,
  cfgLoaded: false,
  months: new Map(),      // 'YYYY-MM' -> tx[]
  monthsLoaded: false,
  all: [],                // 최신순
  amap: new Map(),
  bal: new Map(),
  memoIdx: new Map(),
  tab: 'list',
  ym: C.todayStr().slice(0, 7),
  listMode: 'day',
  flow: 'use',
  selDay: null,
  filter: { a: [], c: [], k: [] },
  openMonth: C.todayStr().slice(0, 7),
  statTab: 'stat',
  memoSort: 'cnt',
  assetYm: null,
  statMode: 'month',
  statKind: 'e',
  statYm: C.todayStr().slice(0, 7),
  statYear: C.todayStr().slice(0, 4),
  budYm: C.todayStr().slice(0, 7),
  unsub: [],
};

const app = document.getElementById('app');
const sheets = document.getElementById('sheets');

const userPath = () => `users/${S.user.uid}`;
const cfgRef = () => doc(db, `${userPath()}/config/main`);
const metaRef = () => doc(db, `${userPath()}/config/meta`);     // 최신 앱 버전 기록 (옛 화면이 설정 덮어쓰기 못 하게)
const bakRef = () => doc(db, `${userPath()}/config/cardbak`);   // 카드 혜택 백업
const APP_VER = 47, APP_DATE = '2026-12-22';
const monthRef = ym => doc(db, `${userPath()}/months/${ym}`);
const monthsCol = () => collection(db, `${userPath()}/months`);
const oldRef = () => doc(db, `${userPath()}/config/oldsum`);   // 옛날 기록 요약 (잔액 출발점·월 목록)
const RECENT_MONTHS = 24; // 앱을 열 때 먼저 불러오는 기간 (최근 2년)

function defaultCfg() {
  return {
    assets: [{ id: 'a' + rid(6), name: '현금', type: 'cash', closed: false, order: 0 }],
    categories: JSON.parse(JSON.stringify(C.DEFAULT_CATEGORIES)),
    favorites: [],
    budgets: [],
    statsExclude: [],
  };
}

// ---------------- 공통 ----------------
let toastTimer;
function toast(msg, opt = {}) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.toggle('warn', !!opt.warn);
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), opt.ms || 2200);
}
const assetName = id => (S.amap.get(id) || {}).name || '(삭제된 자산)';
const activeAssets = () => S.cfg.assets.filter(a => !a.closed).sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
const sortedAssets = () => [...S.cfg.assets].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
const cats = k => (k === 'i' ? S.cfg.categories.income : S.cfg.categories.expense);
const dayLabel = d => { const dt = C.parseDate(d); return `${dt.getMonth() + 1}월 ${dt.getDate()}일 ${C.DOW[dt.getDay()]}요일`; };
const ymLabel = ym => `${ym.slice(0, 4)}년 ${Number(ym.slice(5))}월`;
const monthRange = ym => [`${ym}-01`, `${ym}-${pad(C.daysIn(+ym.slice(0, 4), +ym.slice(5)))}`];

function rebuild() {
  const arr = [];
  for (const list of S.months.values()) for (const r of list) arr.push(r);
  arr.sort((a, b) => (a.t < b.t ? 1 : a.t > b.t ? -1 : 0));
  S.all = arr;
  S.amap = new Map(S.cfg.assets.map(a => [a.id, a]));
  S.bal = S.oldLoaded ? C.computeBalances(arr, S.cfg.assets) : C.computeBalances(arr, S.cfg.assets, oldsumOk() ? S.oldsum : null);
  S.memoIdx = C.buildMemoIndex(arr.slice(0, 5000));
  S.memoStats = C.buildMemoStats(arr);
}

// 지출 분류 순서를 편한가계부 순서로 한 번 맞춤
const CAT_ORDER_1 = '식비,회사 점심,카페,기타,교통/차량,문화생활,마트/편의점,패션/미용,생활용품,정기결제,주거/통신,😝,교육,경조사/회비,부모님,간식,도서,상품권,엄마생활비,할부금,숙박,오차수정,모바일,통신비,자금관리,보험료,적금,의료,가전제품,전자기기,연회비,쇼핑,게임,여행,건강'.split(',');
function reorderCats(cfg) {
  if (cfg.catOrderV >= 1 || !cfg.categories || !Array.isArray(cfg.categories.expense)) return false;
  const cur = cfg.categories.expense;
  const pos = c => { const i = CAT_ORDER_1.indexOf(c); return i < 0 ? 1000 + cur.indexOf(c) : i; };
  cfg.categories = { ...cfg.categories, expense: [...cur].sort((x, y) => pos(x) - pos(y)) };
  cfg.catOrderV = 1;
  return true;
}
// 현대카드_네이버·현대카드_가족 혜택이 비어 있으면 한 번 채움
function fillHyundai(cfg) {
  if (cfg.hyFill1) return false;
  for (const a of cfg.assets || []) {
    if (a.type !== 'credit' || ((a.card || {}).benefits || []).length) continue;
    const n = String(a.name || '');
    const id = /현대/.test(n) && /네이버/.test(n) ? 'naverHyundai1' : /현대/.test(n) && /가족/.test(n) ? 'hyundaiZero2P' : null;
    const p = id && CARD_PRESETS.find(x => x.id === id);
    if (p) a.card = { ...(a.card || {}), ...presetFields(p, (a.card || {}).choices) };
  }
  cfg.hyFill1 = 1;
  return true;
}
// 삼성카드 혜택이 비어 있으면 한 번 채움 (예전엔 저장이 거절돼서 계속 사라졌음)
function fillSamsung(cfg) {
  if (cfg.ssFill1) return false;
  for (const a of cfg.assets || []) {
    if (a.type !== 'credit' || ((a.card || {}).benefits || []).length) continue;
    const p = presetFor(a);
    if (p && p.id === 'samsung2v3') a.card = { ...(a.card || {}), ...presetFields(p, (a.card || {}).choices) };
  }
  cfg.ssFill1 = 1;
  return true;
}
// 카드 혜택 백업: 혜택이 있는 카드의 설정을 따로 보관 (바뀐 카드만)
function backupCards(cfg) {
  if (!S.bakLoaded || S.stale || !cfg) return;
  const upd = {};
  for (const a of cfg.assets || []) {
    const c = a.card;
    if (!c || !(c.benefits || []).length) continue;
    const old = (S.cardBak || {})[a.id];
    if (old && jsame(old.card, c)) continue;
    upd[a.id] = { card: C.fixNestedArrays(jclone(c)), name: a.name, at: C.todayStr() };
  }
  if (!Object.keys(upd).length) return;
  S.cardBak = { ...(S.cardBak || {}), ...upd };
  setDoc(bakRef(), upd, { merge: true }).catch(e => console.warn('카드 혜택 백업 실패', e));
}
window.addEventListener('unhandledrejection', e => { if (e.reason && e.reason.message === 'stale') e.preventDefault(); }); // 옛 버전 저장 막힘은 안내만
function devName() {
  const u = navigator.userAgent;
  const d = /iPhone/.test(u) ? '아이폰' : /iPad/.test(u) ? '아이패드' : /Android/.test(u) ? '안드로이드' : 'PC';
  const app = (navigator.standalone || matchMedia('(display-mode: standalone)').matches) ? ' 홈화면 앱' : '';
  return d + app;
}
function writeStamp(prev) {
  return { appVer: APP_VER, wseq: ((prev && prev.wseq) || 0) + 1, lastWrite: { ver: APP_VER, dev: devName(), at: new Date().toISOString() } };
}
// 새 버전이 올라왔는지 확인 → 있으면 바로 새로고침 (홈 화면 앱이 옛 버전으로 계속 떠 있는 것 방지)
async function checkNewVersion() {
  try {
    const r = await fetch(`./version.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!r.ok) return;
    const { v } = await r.json();
    if (Number(v) > APP_VER) autoReload(`v${v}`);
  } catch (e) { /* 오프라인이면 다음에 */ }
}
function autoReload(why) {
  let last = 0; try { last = +sessionStorage.getItem('cb_reload') || 0; } catch (e) { /* 무시 */ }
  if (Date.now() - last < 60000) return; // 1분 안에 또 새로고침하지 않음 (무한 반복 방지)
  try { sessionStorage.setItem('cb_reload', String(Date.now())); } catch (e) { /* 무시 */ }
  console.log('새 버전으로 새로고침', why);
  hardReload();
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkNewVersion(); });
window.addEventListener('pageshow', () => checkNewVersion());
checkNewVersion();
function staleMsg() { toast(`새 버전(${S.metaVer})이 있어요. 새로고침한 뒤 저장해주세요`); }
async function hardReload() {
  try { const ks = await caches.keys(); await Promise.all(ks.filter(k => k !== 'cashbook-ocr').map(k => caches.delete(k))); } catch (e) { /* 무시 */ } // 글자 인식 파일은 남김
  location.reload();
}
// 설정 저장: 다른 기기에서 바뀐 내용을 덮어쓰지 않도록, 내가 바꾼 부분만 서버 최신본에 합쳐서 저장
const jclone = o => JSON.parse(JSON.stringify(o ?? null));
const jsame = (x, y) => JSON.stringify(x ?? null) === JSON.stringify(y ?? null);
function mergeCfg(base, local, server) {
  if (!server || !base) return local;
  const out = { ...server };
  for (const k of new Set([...Object.keys(local), ...Object.keys(base)])) {
    if (k === 'assets') continue;
    if (!jsame(local[k], base[k])) { if (local[k] === undefined) delete out[k]; else out[k] = local[k]; }
  }
  const bm = new Map((base.assets || []).map(a => [a.id, a]));
  const sm = new Map((server.assets || []).map(a => [a.id, a]));
  const res = [], seen = new Set();
  for (const la of local.assets || []) {
    seen.add(la.id);
    const ba = bm.get(la.id), sa = sm.get(la.id);
    res.push(ba && sa && jsame(la, ba) ? sa : la); // 내가 안 바꾼 자산은 서버 것
  }
  for (const sa of server.assets || []) if (!seen.has(sa.id) && !bm.has(sa.id)) res.push(sa); // 다른 기기에서 추가된 자산
  out.assets = res;
  return out;
}
async function saveCfg() {
  if (S.stale) { staleMsg(); throw new Error('stale'); }
  if (C.hasNestedArrays(S.cfg)) S.cfg = C.fixNestedArrays(S.cfg); // 서버가 못 받는 모양(목록 안 목록)은 미리 바꿈
  const local = jclone(S.cfg);
  const base = S.cfgBase ? jclone(S.cfgBase) : null;
  try {
    let merged = local;
    await runTransaction(db, async tr => {
      const m = await tr.get(metaRef()).catch(() => null);
      const mv = m && m.exists() ? (m.data().minVer || 0) : 0;
      if (mv > APP_VER) { S.metaVer = mv; throw Object.assign(new Error('stale'), { stale: true }); }
      const snap = await tr.get(cfgRef());
      const server = snap.exists() ? snap.data() : null;
      merged = C.fixNestedArrays(mergeCfg(base, local, server));
      Object.assign(merged, writeStamp(server)); // 서버 규칙: 버전 39 이상 + 저장 순번이 맞아야 저장됨
      tr.set(cfgRef(), merged);
    });
    S.cfg = Object.assign(defaultCfg(), jclone(merged));
    S.cfgBase = jclone(merged);
    backupCards(merged);
  } catch (e) {
    if (e.stale) { S.stale = true; render(); staleMsg(); throw e; }
    // 오프라인 등: 바꾼 항목만 저장
    console.warn('설정 합쳐 저장 실패, 바꾼 항목만 저장', e);
    const part = {};
    for (const k of Object.keys(local)) if (!base || !jsame(local[k], base[k])) part[k] = local[k];
    if (Object.keys(part).length) {
      try { await setDoc(cfgRef(), C.fixNestedArrays({ ...part, ...writeStamp(base) }), { merge: true }); }
      catch (e2) { console.error('설정 저장 실패', e2); toast('설정을 저장하지 못했어요. 앱을 다시 열어 확인해 주세요'); throw e2; }
    }
  }
}

// 거래 저장/삭제 (월 문서 단위)
async function writeMonth(ym, list) {
  if (list.length) await setDoc(monthRef(ym), { tx: list });
  else await deleteDoc(monthRef(ym));
  if (ym < S.cutoff) { if (list.length) S.months.set(ym, list); else S.months.delete(ym); touchOld(); }
}

// ---------- 옛날 기록 나중에 불러오기 ----------
// 최근 2년은 실시간으로, 그 전은 앱이 뜬 뒤 폰에 저장된 사본(없으면 서버)에서 불러옴.
// 잔액은 옛날 기록 합계(oldsum)를 출발점으로 써서 옛날 기록을 다 불러오기 전에도 맞게 나옴.
const dataReady = () => S.cfgLoaded && S.monthsLoaded; // 옛날 기록은 기다리지 않음
function oldsumOk() { return !!(S.oldsum && S.oldsum.cutoff === S.cutoff && S.oldsum.t); }
const balPending = () => !S.oldLoaded && !oldsumOk(); // 잔액 계산에 필요한 옛날 기록이 아직 없음
function oldPart() {
  const out = [], ids = [];
  for (const [ym, l] of S.months) if (ym < S.cutoff) { ids.push(ym); for (const r of l) out.push(r); }
  return { list: out, ids: ids.sort() };
}
function oldsumNow(rev) {
  const { list, ids } = oldPart();
  return { cutoff: S.cutoff, months: ids, n: list.length, rev, ...C.balanceBase(list), at: new Date().toISOString() };
}
function oldRevKey() { return `cb_oldrev_${S.user && S.user.uid}`; }
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('시간 초과')), ms))]);
let oldRetry = 0, oldRetryT = null;
function loadOld() {
  if (S.oldP) return S.oldP;
  clearTimeout(oldRetryT);
  const uid = S.user && S.user.uid;
  S.oldP = (async () => {
    const q = query(monthsCol(), where(documentId(), '<', S.cutoff));
    let snap = null, from = 'cache';
    let myRev = null; try { myRev = localStorage.getItem(oldRevKey()); } catch (e) { /* 무시 */ }
    try { snap = await getDocsFromCache(q); } catch (e) { snap = null; }
    const want = (S.oldsum && S.oldsum.months) || null;
    const have = new Set(snap ? snap.docs.map(d => d.id) : []);
    const cacheOk = !!(snap && want && S.oldsum.rev && S.oldsum.rev === myRev && want.every(id => have.has(id)));
    if (!cacheOk) { snap = await withTimeout(getDocsFromServer(q), 30000); from = 'server'; } // 실패하면 아래 catch → 잠시 뒤 다시
    if (!S.user || S.user.uid !== uid) return;
    for (const d of snap.docs) S.months.set(d.id, d.data().tx || []);
    S.oldLoaded = true; oldRetry = 0;
    // 요약 맞추기: 전부 받았을 때만 (사본이 맞거나 서버에서 받은 경우)
    const cur = oldsumNow((S.oldsum && S.oldsum.rev) || rid());
    const o = S.oldsum;
    if (!o || o.cutoff !== cur.cutoff || !jsame(o.months, cur.months) || !jsame(o.t, cur.t) || !jsame(o.a, cur.a) || o.n !== cur.n) {
      if (o && o.cutoff === cur.cutoff) cur.rev = rid();
      S.oldsum = cur;
      try { localStorage.setItem(oldRevKey(), cur.rev); } catch (e) { /* 무시 */ }
      setDoc(oldRef(), cur).catch(e => console.warn('옛날 기록 요약 저장 실패', e));
    }
    try { localStorage.setItem(oldRevKey(), S.oldsum.rev); } catch (e) { /* 무시 */ }
    console.log(`옛날 기록 ${snap.docs.length}개월 (${from})`);
    if (dataReady()) { rebuild(); render(); }
  })().catch(e => {
    console.warn('옛날 기록을 못 불러왔어요, 잠시 뒤 다시', e);
    S.oldP = null;
    const wait = [5, 15, 30, 60][Math.min(oldRetry++, 3)] * 1000;
    oldRetryT = setTimeout(() => { if (S.user && !S.oldLoaded) loadOld(); }, wait);
    if (dataReady()) render();
    throw e;
  });
  S.oldP.catch(() => {});
  return S.oldP;
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && S.user && S.monthsLoaded && !S.oldLoaded && !S.oldP) loadOld(); });
const ensureOld = () => (S.oldLoaded ? Promise.resolve() : loadOld().catch(() => toast('옛날 기록을 아직 못 받았어요. 인터넷 연결을 확인해 주세요')));
// 옛날 달을 고쳤을 때: 요약을 새 번호로 다시 써서 다른 기기가 서버에서 새로 받게 함
let touchT = null;
function touchOld() {
  if (!S.oldLoaded) return;
  clearTimeout(touchT);
  touchT = setTimeout(() => {
    S.oldsum = oldsumNow(rid());
    try { localStorage.setItem(oldRevKey(), S.oldsum.rev); } catch (e) { /* 무시 */ }
    setDoc(oldRef(), S.oldsum).catch(e => console.warn('옛날 기록 요약 저장 실패', e));
  }, 500);
}

async function saveTx(tx, old) {
  const changes = new Map();
  const get = ym => changes.get(ym) || [...(S.months.get(ym) || [])];
  if (old) {
    const ym0 = old.t.slice(0, 7);
    changes.set(ym0, get(ym0).filter(r => r.id !== old.id));
  }
  if (tx) {
    const ym1 = tx.t.slice(0, 7);
    const l = get(ym1).filter(r => r.id !== tx.id);
    l.push(tx);
    l.sort((a, b) => (a.t < b.t ? -1 : 1));
    changes.set(ym1, l);
  }
  for (const [ym, l] of changes) S.months.set(ym, l);
  rebuild();
  render();
  try {
    await Promise.all([...changes].map(([ym, l]) => writeMonth(ym, l)));
  } catch (e) {
    console.error(e);
    toast('저장 실패: ' + e.message);
  }
}

// 여러 월 문서를 한꺼번에 쓰기 (400개씩)
async function writeMonthsBulk(map, onProgress) {
  const entries = [...map];
  let done = 0;
  for (let i = 0; i < entries.length; i += 400) {
    const b = writeBatch(db);
    for (const [ym, list] of entries.slice(i, i + 400)) {
      if (list && list.length) b.set(monthRef(ym), { tx: list });
      else b.delete(monthRef(ym));
    }
    await b.commit();
    done += Math.min(400, entries.length - i);
    onProgress && onProgress(done, entries.length);
  }
  // 옛날 달은 실시간 구독 밖이라 직접 반영
  const old = entries.filter(([ym]) => ym < S.cutoff);
  if (old.length) {
    for (const [ym, list] of old) { if (list && list.length) S.months.set(ym, list); else S.months.delete(ym); }
    touchOld(); rebuild(); render();
  }
}

// ---------------- 로그인 / 데이터 구독 ----------------
function renderLogin(msg = '') {
  app.innerHTML = `
    <div class="login">
      <div class="logo">💰</div>
      <h1>가계부</h1>
      <div class="muted">어디서나 보고 고치는 내 가계부</div>
      <button class="btn" data-act="login" style="min-width:220px">Google로 로그인</button>
      ${msg ? `<div class="muted exp">${esc(msg)}</div>` : ''}
    </div>`;
  document.querySelector('.tabs')?.remove();
  document.querySelector('.fab')?.remove();
}

async function doLogin() {
  const provider = new GoogleAuthProvider();
  try {
    await signInWithPopup(auth, provider);
  } catch (e) {
    if (e.code === 'auth/popup-blocked' || e.code === 'auth/operation-not-supported-in-this-environment') {
      await signInWithRedirect(auth, provider);
    } else if (e.code !== 'auth/popup-closed-by-user' && e.code !== 'auth/cancelled-popup-request') {
      renderLogin('로그인 실패: ' + (e.code || e.message));
    }
  }
}

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(e => console.warn('서비스 워커 등록 실패', e)));
}

// 단축어가 보낸 글자 (?import=...)
try {
  const qs = new URLSearchParams(location.search);
  const imp = qs.get('import');
  if (imp) { S.pendingImport = imp; history.replaceState(null, '', location.pathname); }
} catch (e) { /* 무시 */ }

getRedirectResult(auth).catch(e => renderLogin('로그인 실패: ' + (e.code || e.message)));

onAuthStateChanged(auth, user => {
  S.unsub.forEach(f => f());
  S.unsub = [];
  S.user = user;
  if (!user) { renderLogin(); return; }
  S.cfgLoaded = false; S.monthsLoaded = false; S.months = new Map();
  S.cutoff = C.addMonths(C.todayStr().slice(0, 7), -(RECENT_MONTHS - 1));
  S.oldLoaded = false; S.oldP = null; S.oldsum = null; S.oldsumLoaded = false;
  const kick = () => { // 최근 기록이 뜨면 옛날 기록을 이어서 불러옴 (요약이 없으면 다 불러올 때까지 기다림)
    if (!S.monthsLoaded || !S.oldsumLoaded || S.oldP) return;
    setTimeout(loadOld, oldsumOk() ? 400 : 0);
  };
  S.unsub.push(onSnapshot(oldRef(), snap => {
    const first = !S.oldsumLoaded;
    if (!S.oldLoaded || first) S.oldsum = snap.exists() ? snap.data() : null;
    S.oldsumLoaded = true;
    if (first) { kick(); if (dataReady()) { rebuild(); render(); } }
    else if (S.oldLoaded && snap.exists() && !snap.metadata.hasPendingWrites) {
      const o = snap.data(); let my = null; try { my = localStorage.getItem(oldRevKey()); } catch (e) { /* 무시 */ }
      if (o.rev && o.rev !== my && o.rev !== (S.oldsum && S.oldsum.rev) && o.cutoff === S.cutoff) { S.oldsum = o; for (const k of [...S.months.keys()]) if (k < S.cutoff) S.months.delete(k); S.oldLoaded = false; S.oldP = null; rebuild(); loadOld(); } // 다른 기기에서 옛날 달을 고침
    }
  }, e => { console.warn('옛날 기록 요약을 못 읽었어요', e); S.oldsumLoaded = true; kick(); }));
  app.innerHTML = '<div class="login"><div class="muted" id="loadmsg">설정 받는 중…</div></div>';
  S.unsub.push(onSnapshot(cfgRef(), { includeMetadataChanges: true }, snap => {
    if (snap.exists()) {
      const data = snap.data();
      S.cfgBase = jclone(data);
      S.cfg = Object.assign(defaultCfg(), data);
      S.cfgFresh = !snap.metadata.fromCache;
      // 예전 혜택 기준 업데이트: 화면엔 바로 쓰고, 저장은 서버 최신본을 받은 뒤에만
      const up1 = upgradePresets(S.cfg), up2 = reorderCats(S.cfg), up3 = fillHyundai(S.cfg), up4 = fillSamsung(S.cfg);
      if ((up1 || up2 || up3 || up4) && S.cfgFresh && !snap.metadata.hasPendingWrites && !S.stale) saveCfg().catch(console.error);
      else if (S.cfgFresh) backupCards(S.cfg);
    } else if (snap.metadata.fromCache) {
      return; // 서버 응답을 기다림 (새 기기에서 기존 설정을 덮어쓰지 않도록)
    } else if (!S.cfgLoaded) {
      S.cfg = defaultCfg();
      saveCfg().catch(console.error);
    }
    S.cfgLoaded = true;
    if (!S.monthsLoaded) { const m = document.getElementById('loadmsg'); if (m) m.textContent = '최근 기록 받는 중…'; }
    if (!S._startApplied) { S.tab = S.cfg.startTab || 'list'; S._startApplied = true; }
    if (dataReady()) { rebuild(); render(); }
  }, err => renderLogin('데이터를 못 불러왔어요: ' + err.message)));
  S.stale = false; S.bakLoaded = false; S.cardBak = {};
  S.unsub.push(onSnapshot(metaRef(), snap => {
    S.meta = snap.exists() ? snap.data() : {};
    const mv = S.meta.minVer || 0;
    S.metaVer = mv;
    const was = S.stale;
    S.stale = mv > APP_VER;
    if (S.stale) autoReload(`meta ${mv}`);
    if (!S.stale && mv < APP_VER && !snap.metadata.fromCache) setDoc(metaRef(), { minVer: APP_VER, at: new Date().toISOString() }, { merge: true }).catch(e => console.warn('버전 기록 실패', e));
    if (was !== S.stale && dataReady()) render();
  }, e => console.warn('버전 정보를 못 읽었어요', e)));
  S.unsub.push(onSnapshot(bakRef(), snap => {
    S.cardBak = snap.exists() ? snap.data() : {};
    const first = !S.bakLoaded;
    S.bakLoaded = !snap.metadata.fromCache || S.bakLoaded;
    if (first && S.bakLoaded && S.cfgFresh) backupCards(S.cfg);
  }, e => console.warn('카드 혜택 백업을 못 읽었어요', e)));
  S.unsub.push(onSnapshot(query(monthsCol(), where(documentId(), '>=', S.cutoff)), snap => {
    for (const ch of snap.docChanges()) {
      if (ch.type === 'removed') S.months.delete(ch.doc.id);
      else S.months.set(ch.doc.id, ch.doc.data().tx || []);
    }
    if (snap.metadata.fromCache && snap.empty && !S.monthsLoaded) return;
    S.monthsLoaded = true;
    kick();
    if (!S.cfgLoaded) { const m = document.getElementById('loadmsg'); if (m) m.textContent = '설정 받는 중…'; }
    if (dataReady()) { rebuild(); render(); }
  }, err => renderLogin('데이터를 못 불러왔어요: ' + err.message)));
});

// ---------------- 화면 틀 ----------------
const TABS = [['list', '📒', '내역'], ['stats', '📊', '통계'], ['cards', '💳', '카드'], ['assets', '🏦', '자산'], ['more', '⋯', '더보기']];
function ensureChrome() {
  if (!document.querySelector('.tabs')) {
    const nav = document.createElement('nav');
    nav.className = 'tabs';
    nav.innerHTML = `<div class="in">${TABS.map(([k, ic, n]) => `<button data-act="tab" data-v="${k}"><span class="ic">${ic}</span>${n}</button>`).join('')}</div>`;
    document.body.appendChild(nav);
    const fab = document.createElement('button');
    fab.className = 'fab';
    fab.dataset.act = 'new';
    fab.textContent = '+';
    fab.setAttribute('aria-label', '새 기록');
    document.body.appendChild(fab);
  }
  document.querySelectorAll('.tabs button').forEach(b => b.classList.toggle('on', b.dataset.v === S.tab));
  document.querySelector('.fab').classList.toggle('hidden', S.tab === 'list' || S.tab === 'assets');
  document.body.classList.add('hastabs');
  document.body.classList.toggle('withqbar', S.tab === 'list');
}

function render() {
  if (!S.user || !dataReady()) return;
  ensureChrome();
  const y = window.scrollY;
  const f = { list: viewList, stats: viewStats, assets: viewAssets, cards: viewCards, more: viewMore }[S.tab];
  app.innerHTML = (S.stale ? `<div class="stalebar">새 버전(${S.metaVer})이 있어요. 이 화면은 옛 버전이라 설정 저장을 막아뒀어요. <button class="btn sm" data-act="hardreload">새로고침</button></div>` : '') + f();
  if (S._keepScroll) window.scrollTo(0, y);
  S._keepScroll = false;
  refreshSheets();
  if (S.pendingImport) { const t = S.pendingImport; S.pendingImport = null; setTimeout(() => openCardImport(t), 50); }
}

// 열린 시트 중 데이터 기반 시트는 다시 그림
function refreshSheets() {
  sheets.querySelectorAll('.sheetbg').forEach(el => {
    const fn = el._refresh;
    if (fn) { const body = el.querySelector('.sheetbody'); const st = body.scrollTop; body.innerHTML = fn(); body.scrollTop = st; el._mount && el._mount(el); }
  });
}

// ---------------- 거래 목록 행 ----------------
function txRow(r, opts = {}) {
  const a = assetName(r.a);
  let color, label, sub, sign = '';
  if (r.k === 't') {
    color = 'var(--tr)'; label = r.m || '이체'; sub = `${a} → ${assetName(r.to)}`;
  } else if (r.k === 'adj') {
    color = 'var(--tr)'; label = r.m || '잔액조정'; sub = `${a} · 잔액조정 (통계 제외)`;
  } else {
    color = C.catColor(r.c); label = r.m || r.c || ''; sub = `${r.c || '미분류'} · ${a}`;
  }
  const cls = r.k === 'e' ? 'exp' : r.k === 'i' ? 'inc' : 'trc';
  if (r.k === 'i') sign = '+';
  const amtStr = r.k === 'adj' ? (r.amt > 0 ? '+' : '') + won(r.amt) : sign + won(r.amt);
  const time = opts.showDate ? r.t.slice(2, 10).replace(/-/g, '.') + ' ' : '';
  const hm = S.cfg.showTime && r.t.length > 10 ? r.t.slice(11, 16) : '';
  const tags = (r.tags || []).map(t => `<span class="tag">${esc(t)}</span>`).join('');
  const ex = S.cfg.statsExclude.includes(r.c) ? '<span class="tag" style="background:var(--line);color:var(--sub)">통계제외</span>' : '';
  const ch = (r.k === 't' || r.k === 'adj') ? '↔' : esc(Array.from((r.c || '?').replace(/[^\p{L}\p{N}\p{Extended_Pictographic}]/gu, ''))[0] || '·');
  return `<div class="item" data-act="edit" data-id="${r.id}">
    <div class="dot" style="background:${color}">${ch}</div>
    <div class="grow">
      <div class="t1">${esc(label)}${tags}${ex}</div>
      <div class="t2">${time}${hm ? hm + ' · ' : ''}${esc(sub)}${r.x ? ' · ' + esc(r.x) : ''}</div>
    </div>
    <div class="amt num ${cls}">${amtStr}</div>
  </div>`;
}

function groupDays(list) {
  const days = new Map();
  for (const r of list) {
    const d = r.t.slice(0, 10);
    if (!days.has(d)) days.set(d, []);
    days.get(d).push(r);
  }
  return days;
}

function dayBlocks(list, ex) {
  const days = groupDays(list);
  if (!days.size) return '<div class="empty">기록이 없어요</div>';
  let h = '';
  for (const [d, rs] of days) {
    let inc = 0, exp = 0;
    for (const r of rs) if (C.isCounted(r, ex)) { if (r.k === 'e') exp += r.amt; else inc += r.amt; }
    h += `<div class="day"><div class="dayhead"><span>${dayLabel(d)}</span><span class="num">${inc ? `<span class="inc">+${won(inc)}</span> ` : ''}${exp ? `<span class="exp">-${won(exp)}</span>` : ''}</span></div>${rs.map(r => txRow(r)).join('')}</div>`;
  }
  return h;
}

// ---------------- 필터 ----------------
const hasFilter = () => S.filter.a.length + S.filter.c.length + S.filter.k.length > 0;
function applyFilter(list) {
  const f = S.filter;
  if (!hasFilter()) return list;
  return list.filter(r =>
    (!f.k.length || f.k.includes(r.k)) &&
    (!f.a.length || f.a.includes(r.a) || (r.to && f.a.includes(r.to))) &&
    (!f.c.length || f.c.includes(r.c)));
}
const inRange = (r, from, to) => { const d = r.t.slice(0, 10); return d >= from && d <= to; };
function summaryBox(inc, exp, net, labels = ['수입', '지출', '합계']) {
  return `<div class="summary">
    <div><div class="k">${labels[0]}</div><div class="v num inc">${won(inc)}</div></div>
    <div><div class="k">${labels[1]}</div><div class="v num exp">${won(exp)}</div></div>
    <div><div class="k">${labels[2]}</div><div class="v num">${won(net)}</div></div>
  </div>`;
}

// ---------------- 내역 ----------------
const LIST_MODES = [['day', '일일'], ['cal', '달력'], ['month', '월별'], ['sum', '요약']];
function viewList() {
  const mode = S.listMode;
  const ex = S.cfg.statsExclude;
  const yearMode = mode === 'month';
  const y = S.ym.slice(0, 4);
  const [from, to] = yearMode ? [`${y}-01-01`, `${y}-12-31`] : monthRange(S.ym);
  const list = applyFilter(S.all.filter(r => inRange(r, from, to)));
  const sum = C.sumPeriod(list, from, to, ex);
  const fOn = hasFilter();
  const flowOn = S.flow === 'cash' && !fOn;
  const cf = flowOn ? C.cashFlow(list, S.cfg.assets, from, to, ex) : null;
  const chips = [];
  for (const k of S.filter.k) chips.push(`<button class="chip on" data-act="unfilter" data-k="k" data-v="${k}">${C.KIND[k]} ✕</button>`);
  for (const a of S.filter.a) chips.push(`<button class="chip on" data-act="unfilter" data-k="a" data-v="${a}">${esc(assetName(a))} ✕</button>`);
  for (const c of S.filter.c) chips.push(`<button class="chip on" data-act="unfilter" data-k="c" data-v="${esc(c)}">${esc(c)} ✕</button>`);
  let body = '';
  if (mode === 'cal') {
    body = calendar(list) + (S.selDay ? dayBlocks(list.filter(r => r.t.startsWith(S.selDay)), ex) : '<div class="muted" style="text-align:center;padding:10px">날짜를 누르면 그날 내역이 보여요</div>');
  } else if (mode === 'month') body = monthTable(y, ex);
  else if (mode === 'sum') body = summaryPage(list, from, to, ex);
  else body = dayBlocks(list, ex);
  const nav = yearMode
    ? `<button class="iconbtn" data-act="yr" data-v="-1">◀</button><button class="lbl" data-act="pick" data-k="list" data-y="1">${y}년 ▾</button><button class="iconbtn" data-act="yr" data-v="1">▶</button>`
    : `<button class="iconbtn" data-act="ym" data-v="-1">◀</button><button class="lbl" data-act="pick" data-k="list">${ymLabel(S.ym)} ▾</button><button class="iconbtn" data-act="ym" data-v="1">▶</button>`;
  return `
  <div class="top">
    <div class="monthnav">${nav}</div>
    <button class="iconbtn" data-act="search" title="검색">🔍</button>
    <button class="iconbtn ${fOn ? 'on' : ''}" data-act="filter" title="필터">⏷</button>
  </div>
  <div class="wrap">
    ${+C.todayStr().slice(8) <= 7 && !S.mrSeen ? `<button class="rvbtn" data-act="monthreport" style="background:var(--accent-soft)">🧾 <b>${+C.addMonths(C.todayStr().slice(0, 7), -1).slice(5)}월 결산 보기</b><span class="muted">지난달 수입·지출·예산·카드 혜택 ›</span></button>` : ''}
    <div class="seg full" style="margin-bottom:10px">${LIST_MODES.map(([k, n]) => `<button class="${mode === k ? 'on' : ''}" data-act="listmode" data-v="${k}">${n}</button>`).join('')}</div>
    <div class="card">
      ${fOn ? '' : `<div class="row between" style="margin-bottom:8px"><span class="muted">${flowOn ? '통장에서 실제로 나간 돈 기준' : '카드를 쓴 날 기준'}</span><div class="seg"><button class="${!flowOn ? 'on' : ''}" data-act="flow" data-v="use">쓴 날</button><button class="${flowOn ? 'on' : ''}" data-act="flow" data-v="cash">통장</button></div></div>`}
      ${flowOn ? summaryBox(cf.inc, cf.out, cf.net, ['수입', '나간 돈', '남은 돈']) + `<div class="progress-note">나간 돈 = 카드값 결제 ${won(cf.cardPay)} + 카드 말고 쓴 돈 ${won(cf.spend)}</div>` : summaryBox(sum.inc, sum.exp, sum.net)}
    </div>
    ${chips.length ? `<div class="chips" style="margin:0 2px 10px">${chips.join('')}<button class="chip ghost" data-act="clearfilter">모두 해제</button></div>` : ''}
    ${flowOn && mode !== 'month' ? billsCard(true) : ''}
    ${body}
  </div>
  ${quickBar()}`;
}

function quickBar() {
  return `<div class="quickbar"><div class="in">
    <input id="qtext" placeholder="커피 4,000원" enterkeyhint="done" autocomplete="off">
    <button class="qbtn" data-act="qpaste" title="붙여넣기 입력">📋</button>
    <button class="qbtn" data-act="favpick" title="자주 쓰는 내역">⭐</button>
    <button class="qbtn plus" data-act="new" title="새 기록">+</button>
  </div></div>`;
}

function monthTable(y, ex) {
  const today = C.todayStr();
  const lastM = y === today.slice(0, 4) ? +today.slice(5, 7) : (y > today.slice(0, 4) ? 0 : 12);
  let h = '';
  for (let m = lastM; m >= 1; m--) {
    const ym = `${y}-${pad(m)}`;
    const [f, t] = monthRange(ym);
    const s = C.sumPeriod(applyFilter(S.all.filter(r => inRange(r, f, t))), f, t, ex);
    const open = S.openMonth === ym;
    h += `<div class="mrow" data-act="openmonth" data-v="${ym}">
      <div class="grow"><div style="font-size:18px;font-weight:700">${m}월</div><div class="muted">${m}.1. ~ ${m}.${C.daysIn(+y, m)}.</div></div>
      <div class="num inc" style="min-width:96px;text-align:right">${won(s.inc)}</div>
      <div style="min-width:110px;text-align:right"><div class="num exp">${won(s.exp)}</div><div class="muted num">합계 ${won(s.net)}</div></div>
    </div>`;
    if (open) {
      for (const [ws, we] of C.weeksOfMonth(ym)) {
        const w = C.sumPeriod(applyFilter(S.all.filter(r => inRange(r, ws, we))), ws, we, ex);
        const cur = today >= ws && today <= we;
        h += `<div class="mrow week ${cur ? 'cur' : ''}" data-act="weekgo" data-v="${ws}">
          <div class="grow">${+ws.slice(5, 7)}.${+ws.slice(8)}. ~ ${+we.slice(5, 7)}.${+we.slice(8)}.</div>
          <div class="num inc" style="min-width:96px;text-align:right">${won(w.inc)}</div>
          <div style="min-width:110px;text-align:right"><div class="num exp">${won(w.exp)}</div><div class="muted num">${won(w.net)}</div></div>
        </div>`;
      }
    }
  }
  return `<div class="card" style="padding:4px 14px">${h || '<div class="empty">기록이 없어요</div>'}</div>`;
}

function summaryPage(list, from, to, ex) {
  const sp = C.spendByAssetType(list, S.cfg.assets, from, to, ex);
  const line = (k, v) => `<div class="row between" style="padding:7px 0"><span>${k}</span><span class="num">${won(v)}</span></div>`;
  return `<div class="card"><h3>🏦 자산별 지출</h3>
      ${line('지출 (현금, 은행)', sp.cashbank)}${line('지출 (신용카드)', sp.credit)}${line('지출 (체크카드)', sp.check)}${sp.pay ? line('지출 (페이)', sp.pay) : ''}${sp.etc ? line('지출 (기타)', sp.etc) : ''}
    </div>
    <div class="card">${budgetSummary(S.ym)}</div>
    ${billsCard(true)}
    <div class="card menu">
      <button class="mi" data-act="excsv"><span class="ic">📤</span>엑셀용(CSV) 내보내기<span class="arrow">›</span></button>
      <button class="mi" data-act="exjson"><span class="ic">💾</span>전체 백업 받기<span class="arrow">›</span></button>
    </div>`;
}

function calendar(list) {
  const y = +S.ym.slice(0, 4), m = +S.ym.slice(5);
  const first = new Date(y, m - 1, 1).getDay();
  const n = C.daysIn(y, m);
  const ex = S.cfg.statsExclude;
  const per = new Map();
  for (const r of list) {
    if (!C.isCounted(r, ex)) continue;
    const d = +r.t.slice(8, 10);
    const o = per.get(d) || { e: 0, i: 0 };
    o[r.k] += r.amt;
    per.set(d, o);
  }
  const today = C.todayStr();
  let h = '<div class="card"><div class="cal">' + C.DOW.map((d, i) => `<div class="h" style="${i === 0 ? 'color:var(--exp)' : i === 6 ? 'color:var(--inc)' : ''}">${d}</div>`).join('');
  for (let i = 0; i < first; i++) h += '<div class="c out"></div>';
  for (let d = 1; d <= n; d++) {
    const ds = `${S.ym}-${pad(d)}`;
    const o = per.get(d);
    const dow = (first + d - 1) % 7;
    h += `<div class="c ${ds === today ? 'today' : ''} ${ds === S.selDay ? 'sel' : ''}" data-act="selday" data-v="${ds}"><div class="d" style="${dow === 0 ? 'color:var(--exp)' : dow === 6 ? 'color:var(--inc)' : ''}">${d}</div>${o && o.i ? `<div class="i num">${shortWon(o.i)}</div>` : ''}${o && o.e ? `<div class="e num">${shortWon(o.e)}</div>` : ''}</div>`;
  }
  return h + '</div></div>';
}
const shortWon = n => (Math.abs(n) >= 1000000 ? `${Math.round(n / 10000).toLocaleString('ko-KR')}만` : won(n));

// ---------------- 통계 ----------------
function statRange() {
  if (S.statMode === 'month') { const [f, t] = monthRange(S.statYm); return { from: f, to: t, label: ymLabel(S.statYm), factor: 1, cur: S.statYm === C.todayStr().slice(0, 7) }; }
  return { from: `${S.statYear}-01-01`, to: `${S.statYear}-12-31`, label: `${S.statYear}년`, factor: 12, cur: S.statYear === C.todayStr().slice(0, 4) };
}
function viewStats() {
  const ex = S.cfg.statsExclude;
  const R = statRange();
  const sum = C.sumPeriod(S.all, R.from, R.to, ex);
  const kind = S.statKind;
  let body;
  if (S.statTab === 'budget') body = budgetPanel(R);
  else if (S.statTab === 'memo') body = memoPanel(R, kind, ex);
  else body = statPanel(R, kind, ex);
  return `
  <div class="top"><div class="monthnav"><button class="iconbtn" data-act="statnav" data-v="-1">◀</button><button class="lbl" data-act="pick" data-k="stat" ${S.statMode === 'year' ? 'data-y="1"' : ''}>${R.label} ▾</button><button class="iconbtn" data-act="statnav" data-v="1">▶</button></div>
    <div class="seg"><button class="${S.statMode === 'month' ? 'on' : ''}" data-act="statmode" data-v="month">월</button><button class="${S.statMode === 'year' ? 'on' : ''}" data-act="statmode" data-v="year">연</button></div>
  </div>
  <div class="wrap">
    <div class="rvgrid"><button class="rvbtn" data-act="monthreport">🧾 <b>${+C.addMonths(C.todayStr().slice(0, 7), -1).slice(5)}월 결산</b><span class="muted">수입·지출·예산 ›</span></button><button class="rvbtn" data-act="recurring">🔁 <b>정기결제</b><span class="muted">매달 나가는 돈 ›</span></button></div>
    <button class="rvbtn" data-act="review">📅 <b>${S.all.length ? +C.todayStr().slice(0, 4) - +S.all[S.all.length - 1].t.slice(0, 4) + 1 : ''}년 돌아보기</b><span class="muted">연도별 흐름 · 많이 쓴 곳 · 기록 하이라이트 ›</span></button>
    <div class="row" style="margin-bottom:10px;gap:8px"><div class="seg full grow">${[['stat', '통계'], ['budget', '예산'], ['memo', '내용']].map(([k, n]) => `<button class="${S.statTab === k ? 'on' : ''}" data-act="stattab" data-v="${k}">${n}</button>`).join('')}</div><button class="btn sm sub" data-act="statcopy">복사</button></div>
    ${S.statTab === 'budget' ? '' : `<div class="kindtabs"><button class="${kind === 'i' ? 'on inc' : ''}" data-act="statkind" data-v="i">수입 <b class="num">${won(sum.inc)}</b>원</button><button class="${kind === 'e' ? 'on exp' : ''}" data-act="statkind" data-v="e">지출 <b class="num">${won(sum.exp)}</b>원</button></div>`}
    ${body}
  </div>`;
}

function donut(rows, total) {
  if (!total) return '';
  const top = rows.slice(0, 9);
  const rest = rows.slice(9).reduce((s, [, v]) => s + v, 0);
  if (rest > 0) top.push(['그 외', rest]);
  const R = 70, r = 44, cx = 90, cy = 90;
  let a0 = -Math.PI / 2, g = '';
  for (const [c, v] of top) {
    if (v <= 0) continue;
    const frac = v / total;
    const col = c === '그 외' ? 'var(--tr)' : C.catColor(c);
    if (frac >= 0.9999) { g += `<circle cx="${cx}" cy="${cy}" r="${(R + r) / 2}" fill="none" stroke="${col}" stroke-width="${R - r}"/>`; break; }
    const a1 = a0 + frac * Math.PI * 2;
    const large = a1 - a0 > Math.PI ? 1 : 0;
    const p = (rad, ang) => `${(cx + rad * Math.cos(ang)).toFixed(2)},${(cy + rad * Math.sin(ang)).toFixed(2)}`;
    g += `<path d="M${p(R, a0)} A${R},${R} 0 ${large} 1 ${p(R, a1)} L${p(r, a1)} A${r},${r} 0 ${large} 0 ${p(r, a0)} Z" fill="${col}"><title>${esc(c)} ${(frac * 100).toFixed(1)}%</title></path>`;
    a0 = a1;
  }
  return `<svg viewBox="0 0 180 180" style="width:190px;height:190px;display:block;margin:0 auto">${g}
    <text x="90" y="86" text-anchor="middle" style="fill:var(--sub);font-size:11px">합계</text>
    <text x="90" y="104" text-anchor="middle" style="fill:var(--text);font-size:14px;font-weight:700">${won(total)}</text></svg>`;
}

function statPanel(R, kind, ex) {
  const bc = C.byCategory(S.all, R.from, R.to, kind, ex);
  const rows = bc.rows.map(([c, v]) => {
    const p = bc.total ? v / bc.total * 100 : 0;
    return `<div class="catrow row" data-act="catdetail" data-v="${esc(c)}" style="gap:10px">
      <span class="pct" style="background:${C.catColor(c)}">${Math.round(p)}%</span>
      <span class="grow">${esc(c)}</span><span class="num">${won(v)}</span></div>`;
  }).join('');
  let series = [];
  if (S.statMode === 'month') {
    for (let i = 11; i >= 0; i--) {
      const ym = C.addMonths(S.statYm, -i);
      const [f, t] = monthRange(ym);
      const s = C.sumPeriod(S.all, f, t, ex);
      series.push({ label: String(+ym.slice(5)), e: s.exp, i: s.inc });
    }
  } else {
    const years = [...new Set(S.all.map(r => r.t.slice(0, 4)))].sort();
    for (const yv of years) {
      const s = C.sumPeriod(S.all, `${yv}-01-01`, `${yv}-12-31`, ex);
      series.push({ label: yv.slice(2), e: s.exp, i: s.inc });
    }
  }
  return `<div class="card">${donut(bc.rows, bc.total)}${rows ? `<div style="margin-top:8px">${rows}</div>` : '<div class="empty">기록이 없어요</div>'}
      ${ex.length ? `<div class="progress-note">통계 제외 분류: ${ex.map(esc).join(', ')}</div>` : ''}</div>
    <div class="card">
      <div class="row between"><h3 style="margin:0">${S.statMode === 'month' ? '최근 12개월' : '연도별'} 추이</h3>
      <div class="legend"><span><i style="background:var(--exp)"></i>지출</span><span><i style="background:var(--inc)"></i>수입</span></div></div>
      ${barChart(series)}
    </div>`;
}

function memoPanel(R, kind, ex) {
  const rows = C.byMemo(S.all, R.from, R.to, kind, ex);
  rows.sort((a, b) => S.memoSort === 'amt' ? b.amt - a.amt || b.cnt - a.cnt : b.cnt - a.cnt || b.amt - a.amt);
  return `<div class="card" style="padding:6px 14px">
    <div class="row" style="padding:8px 0;border-bottom:1px solid var(--line)">
      <span class="grow muted">내용</span>
      <button class="link" data-act="memosort" data-v="cnt" style="min-width:56px;text-align:right;${S.memoSort !== 'amt' ? 'font-weight:700' : 'color:var(--sub)'}">건수${S.memoSort !== 'amt' ? '↓' : ''}</button>
      <button class="link" data-act="memosort" data-v="amt" style="min-width:100px;text-align:right;${S.memoSort === 'amt' ? 'font-weight:700' : 'color:var(--sub)'}">금액${S.memoSort === 'amt' ? '↓' : ''}</button>
    </div>
    ${rows.slice(0, 300).map(o => `<div class="row catrow" data-act="memodetail" data-v="${esc(o.key)}">
      <span class="grow" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(o.key)}</span>
      <span class="muted num" style="min-width:56px;text-align:right">${o.cnt}건</span>
      <span class="num" style="min-width:100px;text-align:right">${won(o.amt)}</span></div>`).join('') || '<div class="empty">기록이 없어요</div>'}
  </div>`;
}

function openMemoDetail(key) {
  const R = statRange();
  const kind = S.statKind;
  openSheet(key, () => {
    const list = S.all.filter(r => r.k === kind && inRange(r, R.from, R.to) && ((r.m || '').trim() || `(${r.c || '내용 없음'})`) === key);
    const all = S.all.filter(r => r.k === kind && ((r.m || '').trim() || `(${r.c || '내용 없음'})`) === key);
    return `<div class="card"><div class="row between"><span class="muted">${R.label}</span><span class="num"><b>${won(list.reduce((s, r) => s + r.amt, 0))}</b> · ${list.length}건</span></div>
      <div class="row between" style="margin-top:6px"><span class="muted">전체 기간</span><span class="num">${won(all.reduce((s, r) => s + r.amt, 0))} · ${all.length}건</span></div></div>
      ${dayBlocks(list, S.cfg.statsExclude)}`;
  });
}

function barChart(series, opts = {}) {
  if (!series.length) return '<div class="empty">기록이 없어요</div>';
  const W = 600, H = 150, pb = 18, pt = 8;
  const max = Math.max(1, ...series.map(s => Math.max(s.e || 0, opts.single ? 0 : (s.i || 0))));
  const bw = W / series.length;
  let g = '';
  series.forEach((s, idx) => {
    const x = idx * bw;
    const h1 = (Math.max(0, s.e) / max) * (H - pb - pt);
    if (opts.single) {
      g += `<rect x="${x + bw * 0.2}" y="${H - pb - h1}" width="${bw * 0.6}" height="${h1}" rx="3" fill="${opts.color || 'var(--accent)'}"><title>${s.label}: ${won(s.e)}</title></rect>`;
    } else {
      const h2 = (Math.max(0, s.i) / max) * (H - pb - pt);
      g += `<rect x="${x + bw * 0.12}" y="${H - pb - h1}" width="${bw * 0.36}" height="${h1}" rx="2" fill="var(--exp)"><title>지출 ${won(s.e)}</title></rect>`;
      g += `<rect x="${x + bw * 0.52}" y="${H - pb - h2}" width="${bw * 0.36}" height="${h2}" rx="2" fill="var(--inc)"><title>수입 ${won(s.i)}</title></rect>`;
    }
    g += `<text x="${x + bw / 2}" y="${H - 4}" text-anchor="middle">${s.label}</text>`;
  });
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${g}</svg>
    <div class="muted" style="text-align:right">최대 ${won(max)}</div>`;
}

function openCatDetail(cat) {
  const ex = S.cfg.statsExclude;
  const kind = S.statKind;
  openSheet(cat, () => {
    let series = [], from, to;
    if (S.statMode === 'month') {
      for (let i = 11; i >= 0; i--) {
        const ym = C.addMonths(S.statYm, -i);
        const [f, t] = monthRange(ym);
        const v = S.all.filter(r => r.k === kind && r.c === cat && r.t >= f && r.t.slice(0, 10) <= t).reduce((s, r) => s + r.amt, 0);
        series.push({ label: String(+ym.slice(5)), e: v });
      }
      [from, to] = monthRange(S.statYm);
    } else {
      const years = [...new Set(S.all.map(r => r.t.slice(0, 4)))].sort();
      for (const yv of years) {
        const v = S.all.filter(r => r.k === kind && r.c === cat && r.t.startsWith(yv)).reduce((s, r) => s + r.amt, 0);
        series.push({ label: yv.slice(2), e: v });
      }
      from = `${S.statYear}-01-01`; to = `${S.statYear}-12-31`;
    }
    const list = S.all.filter(r => r.k === kind && r.c === cat && r.t.slice(0, 10) >= from && r.t.slice(0, 10) <= to);
    const avg = series.length ? series.reduce((s, x) => s + x.e, 0) / series.length : 0;
    return `<div class="card"><h3>${S.statMode === 'month' ? '최근 12개월' : '연도별'}</h3>${barChart(series, { single: true, color: C.catColor(cat) })}<div class="muted">평균 ${won(avg)}${ex.includes(cat) ? ' · 통계 제외 분류' : ''}</div></div>
      <div class="muted" style="margin:4px 4px 8px">${S.statMode === 'month' ? ymLabel(S.statYm) : S.statYear + '년'} 내역 ${list.length}건 · ${won(list.reduce((s, r) => s + r.amt, 0))}원</div>
      ${dayBlocks(list, ex)}`;
  });
}

// ---------------- 돌아보기 (전체 기간) ----------------
const addDays = (d, n) => { const t = new Date(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10) + n); return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`; };
function reviewData() {
  const ex = S.cfg.statsExclude;
  const list = S.all.filter(r => C.isCounted(r, ex)); // 최신순
  if (!list.length) return null;
  const years = new Map(), months = new Map(), catY = new Map(), catT = new Map(), memoT = new Map(), memoY = new Map(), dayN = new Map();
  let big = null;
  for (const r of S.all) { if (r.k !== 'adj') { const d = r.t.slice(0, 10); dayN.set(d, (dayN.get(d) || 0) + 1); } }
  for (const r of list) {
    const y = r.t.slice(0, 4), ym = r.t.slice(0, 7);
    const Y = years.get(y) || { i: 0, e: 0 }; const M = months.get(ym) || { i: 0, e: 0 };
    Y[r.k] += r.amt; M[r.k] += r.amt; years.set(y, Y); months.set(ym, M);
    if (r.k !== 'e') continue;
    const c = r.c || '분류 없음';
    catT.set(c, (catT.get(c) || 0) + r.amt);
    const cy = catY.get(c) || new Map(); cy.set(y, (cy.get(y) || 0) + r.amt); catY.set(c, cy);
    const m = (r.m || '').trim();
    if (m) {
      const o = memoT.get(m) || { amt: 0, n: 0 }; o.amt += r.amt; o.n++; memoT.set(m, o);
      const my = memoY.get(y) || new Map(); my.set(m, (my.get(m) || 0) + r.amt); memoY.set(y, my);
    }
    if (!big || r.amt > big.amt) big = r;
  }
  const ys = [...years.keys()].sort();
  const allY = []; for (let y = +ys[0]; y <= +ys[ys.length - 1]; y++) allY.push(String(y));
  const days = [...dayN.keys()].sort();
  let streak = 0, best = 0, bestEnd = null, prev = null;
  for (const d of days) {
    streak = prev && addDays(prev, 1) === d ? streak + 1 : 1;
    if (streak > best) { best = streak; bestEnd = d; }
    prev = d;
  }
  const topMonth = k => [...months].filter(([, v]) => v[k] > 0).sort((a, b) => b[1][k] - a[1][k])[0];
  const busyDay = [...dayN].sort((a, b) => b[1] - a[1])[0];
  return {
    years: allY.map(y => ({ y, ...(years.get(y) || { i: 0, e: 0 }) })),
    cats: [...catT].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([c, t]) => ({ c, t, by: allY.map(y => (catY.get(c).get(y) || 0)) })),
    memos: [...memoT].sort((a, b) => b[1].amt - a[1].amt).slice(0, 10),
    often: [...memoT].sort((a, b) => b[1].n - a[1].n).slice(0, 5),
    memoTop: allY.map(y => { const m = memoY.get(y); if (!m) return null; const [n, v] = [...m].sort((a, b) => b[1] - a[1])[0]; return { y, n, v }; }).filter(Boolean),
    first: S.all[S.all.length - 1], total: S.all.filter(r => r.k !== 'adj').length, dayCount: days.length,
    bestStreak: best, bestEnd, big, topE: topMonth('e'), topI: topMonth('i'), busyDay,
  };
}
function openReview() {
  let cat = null, loading = !S.oldLoaded;
  if (loading) ensureOld().then(() => { loading = false; if (el.isConnected) redraw(); });
  const el = openSheet('돌아보기', () => {
    if (loading) return '<div class="card" style="text-align:center;padding:28px"><div class="muted">옛날 기록까지 불러오는 중…</div></div>';
    const D = reviewData();
    if (!D) return '<div class="empty">기록이 없어요</div>';
    if (!cat) cat = D.cats[0] && D.cats[0].c;
    const ny = D.years.length;
    const C1 = D.cats.find(x => x.c === cat) || D.cats[0];
    const yl = y => (ny > 8 ? y.slice(2) : y);
    const peak = C1 ? C1.by.reduce((m, v, i) => (v > C1.by[m] ? i : m), 0) : 0;
    const lastY = D.years[ny - 1].y, prevY = D.years[ny - 2];
    const hl = (k, v, sub) => `<div class="rvrow"><span class="muted">${k}</span><span style="text-align:right"><b>${v}</b>${sub ? `<div class="muted" style="font-size:12px">${sub}</div>` : ''}</span></div>`;
    const fd = d => `${d.slice(0, 4)}.${+d.slice(5, 7)}.${+d.slice(8, 10)}`;
    return `
    <div class="card"><h3>기록 하이라이트</h3>
      ${hl('기록 시작', fd(D.first.t), `${ny}년 동안 ${D.total.toLocaleString()}건 · ${D.dayCount.toLocaleString()}일 기록`)}
      ${D.topE ? hl('가장 많이 쓴 달', ymLabel(D.topE[0]), `지출 ${won(D.topE[1].e)}원`) : ''}
      ${D.topI ? hl('가장 많이 번 달', ymLabel(D.topI[0]), `수입 ${won(D.topI[1].i)}원`) : ''}
      ${D.big ? hl('가장 큰 결제', `${won(D.big.amt)}원`, `${fd(D.big.t)} · ${esc(D.big.m || D.big.c || '')}`) : ''}
      ${D.busyDay ? hl('기록이 가장 많은 날', fd(D.busyDay[0]), `${D.busyDay[1]}건`) : ''}
      ${hl('가장 오래 이어서 기록', `${D.bestStreak.toLocaleString()}일`, D.bestEnd ? `${fd(addDays(D.bestEnd, -(D.bestStreak - 1)))} ~ ${fd(D.bestEnd)}` : '')}
    </div>
    <div class="card"><h3>연도별 수입·지출</h3>
      ${barChart(D.years.map(x => ({ label: yl(x.y), e: x.e, i: x.i })))}
      <div class="row" style="gap:12px;font-size:12px;margin:2px 0 8px"><span><i class="lgd" style="background:var(--exp)"></i>지출</span><span><i class="lgd" style="background:var(--inc)"></i>수입</span></div>
      <table class="rvtab"><tr><th>연도</th><th>수입</th><th>지출</th><th>남은 돈</th></tr>
      ${[...D.years].reverse().map(x => `<tr><td>${x.y}</td><td class="num inc">${won(x.i)}</td><td class="num exp">${won(x.e)}</td><td class="num ${x.i - x.e < 0 ? 'exp' : ''}">${won(x.i - x.e)}</td></tr>`).join('')}</table>
      ${prevY ? `<div class="muted" style="font-size:12px;margin-top:6px">${lastY}년은 아직 진행 중이라 1년 치가 아니에요.</div>` : ''}
    </div>
    ${C1 ? `<div class="card"><h3>분류별 변화</h3>
      <div class="chips" style="margin-bottom:8px">${D.cats.map(x => `<button class="chip ${x.c === C1.c ? 'on' : ''}" data-act="rvcat" data-v="${esc(x.c)}">${esc(x.c)}</button>`).join('')}</div>
      ${barChart(C1.by.map((v, i) => ({ label: yl(D.years[i].y), e: v })), { single: true, color: C.catColor(C1.c) })}
      <div class="muted">전체 ${won(C1.t)}원 · 가장 많이 쓴 해 ${D.years[peak].y}년 (${won(C1.by[peak])}원)</div>
    </div>` : ''}
    <div class="card"><h3>많이 쓴 곳</h3>
      ${D.memos.map(([m, o], i) => `<div class="rvrow"><span><span class="muted">${i + 1}</span> ${esc(m)}</span><span class="num">${won(o.amt)} <span class="muted" style="font-size:12px">${o.n.toLocaleString()}번</span></span></div>`).join('')}
      <div class="muted" style="margin:12px 0 4px">자주 간 곳</div>
      ${D.often.map(([m, o]) => `<div class="rvrow"><span>${esc(m)}</span><span class="num">${o.n.toLocaleString()}번</span></div>`).join('')}
      <div class="muted" style="margin:12px 0 4px">해마다 가장 많이 쓴 곳</div>
      ${[...D.memoTop].reverse().map(x => `<div class="rvrow"><span class="muted">${x.y}</span><span>${esc(x.n)} <span class="num muted" style="font-size:12px">${won(x.v)}</span></span></div>`).join('')}
    </div>
    <div class="muted" style="font-size:12px;margin:0 4px 12px">통계에서 빼기로 한 분류(${(S.cfg.statsExclude || []).length}개)와 이체는 계산에 넣지 않았어요.</div>`;
  });
  const redraw = () => { const b = el.querySelector('.sheetbody'); if (b) b.innerHTML = el._draw(); };
  el._local = { rvcat: t => { cat = t.dataset.v; redraw(); } };
}

// ---------------- 통계 복사 ----------------
function statCopyData() {
  const R = statRange();
  const ex = S.cfg.statsExclude;
  const kind = S.statKind;
  const kn = kind === 'i' ? '수입' : '지출';
  const pct = (v, t) => (t ? (v / t * 100).toFixed(1) : '0.0') + '%';
  if (S.statTab === 'budget') {
    const B = budgetCalc(R.from, R.to, R.factor);
    if (!B.items.length) return null;
    const text = [`🎯 ${R.label} 예산`, `전체 ${won(B.total)}원 중 ${won(B.spentAll)}원 사용 (${Math.round(B.pct)}%) · ${B.left >= 0 ? `${won(B.left)}원 남음` : `${won(-B.left)}원 초과`}`, '',
      ...B.items.map(x => `· ${x.b.name} ${won(x.spent)} / ${won(x.amount)}원 (${Math.round(x.pct)}%) · ${x.left >= 0 ? `${won(x.left)} 남음` : `${won(-x.left)} 초과`}`)].join('\n');
    const tsv = [['항목', '예산', '사용', '남음', '사용률'].join('\t'), ['전체', B.total, B.spentAll, B.left, Math.round(B.pct) + '%'].join('\t'),
      ...B.items.map(x => [x.b.name, x.amount, x.spent, x.left, Math.round(x.pct) + '%'].join('\t'))].join('\n');
    return { text, tsv };
  }
  if (S.statTab === 'memo') {
    const rows = C.byMemo(S.all, R.from, R.to, kind, ex);
    rows.sort((a, b) => S.memoSort === 'amt' ? b.amt - a.amt || b.cnt - a.cnt : b.cnt - a.cnt || b.amt - a.amt);
    if (!rows.length) return null;
    const total = rows.reduce((s, o) => s + o.amt, 0);
    const text = [`🧾 ${R.label} ${kn} 내용별 (${S.memoSort === 'amt' ? '금액순' : '건수순'})`, `합계 ${won(total)}원`, '',
      ...rows.map((o, i) => `${i + 1}. ${o.key} ${o.cnt}건 ${won(o.amt)}원`)].join('\n');
    const tsv = [['내용', '건수', '금액'].join('\t'), ...rows.map(o => [o.key, o.cnt, o.amt].join('\t'))].join('\n');
    return { text, tsv };
  }
  const bc = C.byCategory(S.all, R.from, R.to, kind, ex);
  if (!bc.rows.length) return null;
  const text = [`📊 ${R.label} ${kn} ${won(bc.total)}원`, '', ...bc.rows.map(([c, v], i) => `${i + 1}. ${c} ${won(v)}원 (${pct(v, bc.total)})`)].join('\n');
  const tsv = [['분류', '금액', '비율'].join('\t'), ...bc.rows.map(([c, v]) => [c, v, pct(v, bc.total)].join('\t')), ['합계', bc.total, '100%'].join('\t')].join('\n');
  return { text, tsv };
}
async function copyText(t) {
  try { await navigator.clipboard.writeText(t); return true; } catch {
    const ta = document.createElement('textarea');
    ta.value = t; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    let ok = false; try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove(); return ok;
  }
}
function openStatCopy() {
  const d = statCopyData();
  if (!d) { toast('복사할 내용이 없어요'); return; }
  const el = openSheet('복사', () => `
    <div class="grid2" style="margin-bottom:10px"><button class="btn" data-act="cp_text">글자로 복사<br><small>카톡·메모</small></button><button class="btn sub" data-act="cp_tsv">표로 복사<br><small>엑셀·구글 시트</small></button></div>
    <div class="card"><div class="muted" style="margin-bottom:6px">미리보기 (글자)</div><pre style="white-space:pre-wrap;margin:0;font:inherit;font-size:13px">${esc(d.text.split('\n').slice(0, 14).join('\n'))}${d.text.split('\n').length > 14 ? '\n…' : ''}</pre></div>`);
  el._local = {
    cp_text: async () => { const ok = await copyText(d.text); closeSheet(); toast(ok ? '복사했어요. 카톡이나 메모에 붙여넣으세요' : '복사하지 못했어요'); },
    cp_tsv: async () => { const ok = await copyText(d.tsv); closeSheet(); toast(ok ? '복사했어요. 엑셀·시트 첫 칸에 붙여넣으세요' : '복사하지 못했어요'); },
  };
}

// ---------------- 예산 ----------------
function budgetCalc(from, to, factor) {
  const items = (S.cfg.budgets || []).map(b => {
    const spent = S.all.filter(r => r.k === 'e' && b.cats.includes(r.c) && inRange(r, from, to)).reduce((s, r) => s + r.amt, 0);
    const amount = b.amount * factor;
    return { b, amount, spent, left: amount - spent, pct: amount ? spent / amount * 100 : 0 };
  });
  const cats = new Set(items.flatMap(x => x.b.cats));
  const spentAll = S.all.filter(r => r.k === 'e' && cats.has(r.c) && inRange(r, from, to)).reduce((s, r) => s + r.amt, 0);
  const total = (Number(S.cfg.budgetTotal) || items.reduce((s, x) => s + x.b.amount, 0)) * factor;
  return { items, total, spentAll, left: total - spentAll, pct: total ? spentAll / total * 100 : 0 };
}
// 저장할 때: 그 분류가 들어간 예산이 얼마나 남았는지 알려줌
function budgetToast(rec, done) {
  const b = rec && rec.k === 'e' && rec.amt > 0 && (S.cfg.budgets || []).find(x => (x.cats || []).includes(rec.c) && x.amount > 0);
  if (!b) { toast(done); return; }
  const [from, to] = monthRange(rec.t.slice(0, 7));
  const spent = S.all.filter(r => r.k === 'e' && b.cats.includes(r.c) && inRange(r, from, to)).reduce((t, r) => t + r.amt, 0);
  const left = b.amount - spent;
  if (left < 0) toast(`${done} · ${b.name} 예산 ${won(-left)}원 넘었어요`, { warn: true, ms: 3500 });
  else toast(`${done} · ${b.name} 예산 ${Math.round(spent / b.amount * 100)}% 썼어요 · 남은 ${won(left)}원`, { ms: 3200 });
}
function todayPct(R) {
  if (!R.cur) return null;
  const d = new Date();
  if (S.statMode === 'year' && R.factor === 12) {
    const start = new Date(d.getFullYear(), 0, 1), end = new Date(d.getFullYear() + 1, 0, 1);
    return (d - start) / (end - start) * 100;
  }
  return d.getDate() / C.daysIn(d.getFullYear(), d.getMonth() + 1) * 100;
}
function bRow(name, amount, spent, pct, left, tp) {
  return `<div class="brow">
    <div class="bl"><div class="muted">${esc(name)}</div><div class="num" style="font-weight:600">${won(amount)}원</div></div>
    <div class="br">
      <div class="bbar ${pct > 100 ? 'over' : ''}"><i style="width:${Math.min(100, pct)}%"></i>${tp != null ? `<em style="left:${tp}%"></em>` : ''}<span class="num">${Math.round(pct)}%</span></div>
      <div class="row between" style="margin-top:3px"><span class="num" style="color:var(--accent)">${won(spent)}</span><span class="num ${left < 0 ? 'exp' : ''}">${left < 0 ? '-' : ''}${won(Math.abs(left))}</span></div>
    </div></div>`;
}
function budgetPanel(R) {
  const B = budgetCalc(R.from, R.to, R.factor);
  const tp = todayPct(R);
  if (!B.items.length) return `<div class="card"><div class="empty" style="padding:20px 0">아직 예산이 없어요</div><button class="btn block" data-act="budget">예산 설정</button></div>`;
  return `<div class="card">
      <div class="row between"><div><div class="muted">남은 예산${R.factor === 12 ? ' (연간)' : ''}</div><div class="num" style="font-size:28px;font-weight:700">${won(B.left)}원</div></div><button class="btn sm sub" data-act="budget">예산설정 ›</button></div>
      ${tp != null ? '<div class="muted" style="text-align:right;margin-top:6px">세로선 = 오늘</div>' : ''}
      ${bRow(`전체 예산${S.cfg.budgetTotal ? '' : ' (항목 합계)'}`, B.total, B.spentAll, B.pct, B.left, tp)}
    </div>
    <div class="card">${B.items.map(x => bRow(x.b.name, x.amount, x.spent, x.pct, x.left, tp)).join('')}</div>`;
}
function budgetSummary(ym) {
  const [f, t] = monthRange(ym);
  const B = budgetCalc(f, t, 1);
  if (!B.items.length) return `<div class="row between"><div><b>예산</b><div class="muted">분류별로 월 예산을 정해보세요</div></div><button class="btn sm" data-act="budget">설정</button></div>`;
  const R = { cur: ym === C.todayStr().slice(0, 7), factor: 1 };
  const save = S.statMode; S.statMode = 'month';
  const tp = todayPct(R);
  S.statMode = save;
  return `<div class="row between"><b>🎯 ${ymLabel(ym)} 예산</b><button class="link" data-act="gobudget">자세히</button></div>${bRow('전체 예산', B.total, B.spentAll, B.pct, B.left, tp)}`;
}

// ---------------- 자산 ----------------
function checkUsage(a, from, to) {
  if (!from) [from, to] = monthRange(C.todayStr().slice(0, 7));
  return S.all.filter(r => r.a === a.id && r.k === 'e' && inRange(r, from, to)).reduce((s, r) => s + r.amt, 0);
}
function displayBal(a) { return S.bal.get(a.id) || 0; }
// 신용카드 결제 대기·미결제 (결제일을 알면 사용 내역 기준, 모르면 잔액 기준)
function cardDue(a) {
  const b = C.cardBills(S.all, a);
  if (b) { const p = b.pending ? b.pending.amt : 0; return { pending: p, unpaid: p + b.current.amt, b }; }
  // 결제일을 모르면 이번 달 사용액만 미결제로 봄
  return { pending: 0, unpaid: checkUsage(a), b: null };
}
function viewAssets() {
  const mode = S.cfg.assetMode || 'month';
  const curYm = C.todayStr().slice(0, 7);
  const ym = S.assetYm || curYm;
  const isCur = ym === curYm;
  const [from, to] = monthRange(ym);
  const monthBal = mode === 'month' ? C.computeBalances(S.all.filter(r => inRange(r, from, to)), S.cfg.assets) : null;
  const valOf = a => {
    if (a.type === 'credit') {
      if (mode === 'month' && !isCur) { const u = checkUsage(a, from, to); return { v: -u, cols: [null, u] }; }
      const d = cardDue(a);
      return { v: -d.unpaid, cols: [d.pending, d.unpaid] };
    }
    if (a.type === 'check' && a.linked) { const u = mode === 'month' ? checkUsage(a, from, to) : checkUsage(a); return { v: -u, skip: true }; }
    return { v: mode === 'month' ? (monthBal.get(a.id) || 0) : displayBal(a) };
  };
  const order = ['cash', 'bank', 'credit', 'check', 'pay', 'invest', 'loan', 'etc'];
  const groups = new Map(order.map(k => [k, []]));
  const closed = [];
  for (const a of sortedAssets()) (a.closed ? closed : (groups.get(a.type) || groups.get('etc'))).push(a);
  let plus = 0, minus = 0;
  const vals = new Map();
  for (const a of sortedAssets()) {
    if (a.closed) continue;
    const o = valOf(a); vals.set(a.id, o);
    if (o.skip) continue;
    if (o.v >= 0) plus += o.v; else minus += o.v;
  }
  const money = (v, neg) => `<span class="num ${v < 0 || neg ? 'exp' : ''}">${won(Math.abs(v))}원</span>`;
  let h = '';
  for (const [k, list] of groups) {
    if (!list.length) continue;
    if (k === 'credit') {
      const sumP = list.reduce((s, a) => s + (vals.get(a.id).cols[0] || 0), 0);
      const sumU = list.reduce((s, a) => s + (vals.get(a.id).cols[1] || 0), 0);
      const showP = !(mode === 'month' && !isCur);
      const dues = list.map(a => (cardDue(a).b)).filter(Boolean);
      const pendDates = dues.filter(b => b.pending).map(b => b.pending.payDate);
      const curDates = dues.filter(b => b.current.amt).map(b => b.current.payDate);
      h += `<div class="agroup"><div class="ghead"><span>카드</span>
        ${showP ? `<span class="gcol"><small>결제예정금액</small>${money(sumP, sumP > 0)}</span>` : ''}
        <span class="gcol"><small>${showP ? '미결제금액' : '그 달 사용'}</small>${money(sumU, sumU > 0)}</span></div>
        ${list.map(a => { const o = vals.get(a.id); return `<div class="item" data-act="asset" data-id="${a.id}"><div class="grow t1">${esc(a.name)}</div>${showP ? `<div class="gcol">${money(o.cols[0], o.cols[0] > 0)}</div>` : ''}<div class="gcol">${money(o.cols[1], o.cols[1] > 0)}</div></div>`; }).join('')}
      </div>`;
      continue;
    }
    const sub = list.reduce((s, a) => s + vals.get(a.id).v, 0);
    h += `<div class="agroup"><div class="ghead"><span>${C.typeName(k)}</span>${money(sub)}</div>
      ${list.map(a => { const o = vals.get(a.id); return `<div class="item" data-act="asset" data-id="${a.id}"><div class="grow"><div class="t1">${esc(a.name)}</div>${a.type === 'check' && a.linked ? `<div class="t2">${esc(assetName(a.linked))} 연결</div>` : ''}</div>${money(o.v)}</div>`; }).join('')}
    </div>`;
  }
  if (closed.length) {
    h += `<details class="agroup"><summary class="ghead" style="cursor:pointer">해지·숨김 (${closed.length})</summary>${closed.map(a => `<div class="item" data-act="asset" data-id="${a.id}"><div class="grow t1">${esc(a.name)}</div><span class="muted">${C.typeName(a.type)}</span></div>`).join('')}</details>`;
  }
  const lbl = mode === 'month' ? `<button class="mlbl" data-act="pick" data-k="asset">${isCur ? `${+ym.slice(5)}월` : `${ym.slice(2, 4)}.${+ym.slice(5)}월`} ▾</button>` : '<span class="muted" style="font-size:13px">누적</span>';
  return `
  <div class="atop">
    <div>${lbl}</div>
    <h1>자산</h1>
    <div style="text-align:right"><button class="iconbtn" data-act="assetmgr" title="관리">✎</button><button class="iconbtn" data-act="assetedit" title="자산 추가" style="font-size:24px">＋</button></div>
  </div>
  ${balPending() ? `<div class="pendbar">옛날 기록을 받는 중이라 잔액이 아직 정확하지 않아요…${S.oldP ? '' : ' <button class="link" data-act="oldretry">다시 받기</button>'}</div>` : ''}
  <div class="asum">${summaryBox(plus, -minus, plus + minus, ['자산', '부채', '합계']).replace('class="v num exp">', 'class="v num exp">-').replace('-0<', '0<')}</div>
  <div class="aflat">${h}
    ${mode === 'cum' ? '<div class="progress-note" style="padding:10px 16px">누적 보기: 옛날 앱에서 가져온 기록은 시작 잔액이 없어서, 자산을 눌러 <b>현재 잔액 맞추기</b>를 한 번씩 해주세요.</div>' : ''}
  </div>`;
}

function openAsset(id) {
  const a = S.amap.get(id);
  if (!a) return;
  const st = { ym: (S.cfg.assetMode || 'month') === 'month' && S.assetYm ? S.assetYm : C.todayStr().slice(0, 7), tab: 'day' };
  // 이 자산에 영향을 주는 기록과 변화량
  const linkedChecks = new Set(S.cfg.assets.filter(x => x.type === 'check' && x.linked === id).map(x => x.id));
  const isLinkedCheck = a.type === 'check' && a.linked;
  const delta = r => {
    if (r.k === 'adj') return r.a === id ? r.amt : 0;
    if (r.k === 't') return (r.to === id ? r.amt : 0) - (r.a === id ? r.amt : 0);
    const mine = r.a === id || linkedChecks.has(r.a);
    if (!mine) return 0;
    return r.k === 'i' ? r.amt : -r.amt;
  };
  const touches = r => r.a === id || r.to === id || linkedChecks.has(r.a);
  const dayBefore = d => { const x = C.parseDate(d); x.setDate(x.getDate() - 1); return C.ymd(x); };
  // 기간 시작 직전 잔액
  const startBal = from => {
    if (a.type === 'credit') {
      const b = C.cardBills(S.all, a, dayBefore(from));
      if (b) return -((b.pending ? b.pending.amt : 0) + b.current.amt);
      return 0;
    }
    if (isLinkedCheck) return 0;
    if ((S.cfg.assetMode || 'month') === 'month' && st.tab === 'day') return 0;
    if ((S.cfg.assetMode || 'month') === 'month') return 0;
    let s = 0;
    for (const r of S.all) if (r.t.slice(0, 10) < from && touches(r)) s += delta(r);
    return s;
  };
  const flows = list => {
    let inn = 0, out = 0;
    for (const r of list) { const d = delta(r); if (d > 0) inn += d; else out -= d; }
    return { inn, out, net: inn - out };
  };
  const perfRow = () => {
    if (a.type !== 'credit' && a.type !== 'check') return '';
    const cs = a.card || {};
    const goals = (cs.goals || []).map(Number).filter(Boolean).sort((x, y) => x - y);
    const today = C.todayStr();
    const ref = st.ym === today.slice(0, 7) ? today : monthRange(st.ym)[1];
    const per = C.periodOf(ref, cs.perfStartDay || 1);
    const perf = C.cardPerformance(S.all, a, per).total;
    const goal = goals.find(g => g > perf) || goals[goals.length - 1] || 0;
    const fmt = d => `${d.slice(2, 4)}.${+d.slice(5, 7)}.${+d.slice(8)}`;
    const col = (k, v, align, extra = '') => `<div style="text-align:${align};min-width:0"><div class="muted" style="font-size:12px;white-space:nowrap">${k}</div><div class="num" style="margin-top:2px;white-space:nowrap;${extra}">${v}</div></div>`;
    return `<div class="card" style="padding:10px 16px">
      <div class="muted" style="font-size:12px;margin-bottom:6px">실적 기간 ${fmt(per[0])} ~ ${fmt(per[1])}</div>
      <div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px">
        ${col('실적 기준', goal ? `${won(goal)}원${perf >= goal ? ' <span style="color:var(--ok)">✔</span>' : ''}` : `<button class="link" data-act="cardset" data-id="${id}">설정하기</button>`, 'left', 'font-weight:700')}
        ${col('실적 사용금액', `${won(perf)}원`, 'center')}
        ${col('남은 금액', goal ? `${won(Math.max(0, goal - perf))}원` : '-', 'right', 'color:var(--sub)')}
      </div></div>`;
  };
  const rowHtml = (r, bal) => {
    const d = delta(r);
    const label = r.k === 't' ? '이체' : r.k === 'adj' ? '잔액조정' : (r.c || '');
    const sub = r.k === 't' ? `${esc(assetName(r.a))} → ${esc(assetName(r.to))}` : esc(assetName(r.a));
    const cls = d > 0 ? 'inc' : d < 0 ? 'exp' : 'muted';
    return `<div class="item" data-act="edit" data-id="${r.id}">
      <div class="alabel">${esc(label)}</div>
      <div class="grow"><div class="t1">${esc(r.m || label)}${(r.tags || []).map(t => `<span class="tag">${esc(t)}</span>`).join('')}</div><div class="t2">${sub}</div></div>
      <div style="text-align:right"><div class="num ${cls}" style="font-weight:600">${won(Math.abs(r.amt))}원</div>${bal == null ? '' : `<div class="muted num" style="font-size:12px">${won(bal)}</div>`}</div></div>`;
  };
  const draw = () => {
    const showBal = !isLinkedCheck;
    let head = '', body = '';
    if (st.tab === 'day') {
      const [from, to] = monthRange(st.ym);
      const list = S.all.filter(r => touches(r) && inRange(r, from, to));
      const asc = [...list].reverse();
      let bal = startBal(from);
      const balOf = new Map();
      for (const r of asc) { bal += delta(r); balOf.set(r.id, bal); }
      const f = flows(list);
      head = `<div class="summary s4">
        <div><div class="k">입금</div><div class="v num inc">${won(f.inn)}</div></div>
        <div><div class="k">출금</div><div class="v num exp">${won(f.out)}</div></div>
        <div><div class="k">합계</div><div class="v num">${won(f.net)}</div></div>
        ${showBal ? `<div><div class="k">누적잔액</div><div class="v num">${won(bal)}</div></div>` : ''}</div>`;
      const days = groupDays(list);
      for (const [d, rs] of days) {
        const ff = flows(rs);
        const dt = C.parseDate(d);
        body += `<div class="day"><div class="dayhead" data-act="ad_day" data-d="${d}" style="cursor:pointer"><span><b style="font-size:17px;color:var(--text)">${dt.getDate()}</b> ${C.DOW[dt.getDay()]}요일 <span class="dayadd">＋</span></span><span class="num"><span class="inc">${won(ff.inn)}원</span> &nbsp;<span class="exp">${won(ff.out)}원</span></span></div>
          ${rs.map(r => rowHtml(r, showBal ? balOf.get(r.id) : null)).join('')}</div>`;
      }
      if (!list.length) body = '<div class="empty">이 달 기록이 없어요</div>';
    } else {
      const periods = [];
      if (st.tab === 'month') {
        const y = st.ym.slice(0, 4);
        const now = C.todayStr().slice(0, 7);
        for (let m = 12; m >= 1; m--) { const ym = `${y}-${pad(m)}`; if (ym <= now) periods.push([`${m}월`, ...monthRange(ym)]); }
      } else {
        const ys = [...new Set(S.all.filter(touches).map(r => r.t.slice(0, 4)))].sort().reverse();
        for (const y of ys) periods.push([`${y}년`, `${y}-01-01`, `${y}-12-31`]);
      }
      const rows = periods.map(([lbl, f, t]) => {
        const list = S.all.filter(r => touches(r) && inRange(r, f, t));
        const fl = flows(list);
        return `<div class="mrow"><div class="grow"><b>${lbl}</b></div><div class="num inc" style="min-width:92px;text-align:right">${won(fl.inn)}</div><div class="num exp" style="min-width:92px;text-align:right">${won(fl.out)}</div><div class="num" style="min-width:92px;text-align:right">${won(fl.net)}</div></div>`;
      }).join('');
      const all = periods.length ? S.all.filter(r => touches(r) && inRange(r, periods[periods.length - 1][1], periods[0][2])) : [];
      const f = flows(all);
      head = `<div class="summary"><div><div class="k">입금</div><div class="v num inc">${won(f.inn)}</div></div><div><div class="k">출금</div><div class="v num exp">${won(f.out)}</div></div><div><div class="k">합계</div><div class="v num">${won(f.net)}</div></div></div>`;
      body = `<div class="card" style="padding:4px 14px"><div class="mrow muted" style="font-size:12px"><div class="grow"></div><div style="min-width:92px;text-align:right">입금</div><div style="min-width:92px;text-align:right">출금</div><div style="min-width:92px;text-align:right">합계</div></div>${rows || '<div class="empty">기록이 없어요</div>'}</div>`;
    }
    const navLbl = st.tab === 'day' ? ymLabel(st.ym) : st.tab === 'month' ? `${st.ym.slice(0, 4)}년` : '전체';
    return `<div class="row between" style="margin-bottom:6px">
        <div class="monthnav">${st.tab === 'year' ? '' : `<button class="iconbtn" data-act="ad_nav" data-v="-1">◀</button>`}<button class="lbl" data-act="ad_pick" ${st.tab === 'year' ? 'disabled' : ''}>${navLbl}${st.tab === 'year' ? '' : ' ▾'}</button>${st.tab === 'year' ? '' : `<button class="iconbtn" data-act="ad_nav" data-v="1">▶</button>`}</div>
        <div class="row" style="gap:2px"><button class="iconbtn" data-act="ad_stat" title="통계">📊</button><button class="iconbtn" data-act="assetedit" data-id="${id}" title="편집">✎</button></div></div>
      <div class="seg full" style="margin-bottom:10px">${[['day', '일일'], ['month', '월별'], ['year', '연별']].map(([k, n]) => `<button class="${st.tab === k ? 'on' : ''}" data-act="ad_tab" data-v="${k}">${n}</button>`).join('')}</div>
      <div class="card">${head}</div>
      ${perfRow()}
      ${body}
      <div class="row" style="gap:8px;margin-top:6px;flex-wrap:wrap">
        ${isLinkedCheck ? '' : `<button class="btn sm sub" data-act="adjust" data-id="${id}">현재 잔액 맞추기</button>`}
        <button class="btn sm sub" data-act="filterasset" data-id="${id}">내역 탭에서 보기</button>
      </div>
      <div style="height:70px"></div>
      <div class="adfab">${a.type === 'credit' ? `<button class="fab2" data-act="cardpay" data-id="${id}">결제</button>` : ''}<button class="fab2 plus" data-act="ad_new">+</button></div>`;
  };
  const el = openSheet(a.name, draw, null, { full: true });
  el._refresh = draw;
  const redraw = () => { const b = el.querySelector('.sheetbody'); b.innerHTML = draw(); };
  el._local = {
    ad_tab: t => { st.tab = t.dataset.v; redraw(); },
    ad_nav: t => {
      if (st.tab === 'day') st.ym = C.addMonths(st.ym, +t.dataset.v);
      else st.ym = `${+st.ym.slice(0, 4) + +t.dataset.v}${st.ym.slice(4)}`;
      redraw(); el.querySelector('.sheetbody').scrollTop = 0;
    },
    ad_pick: () => openPicker('custom', st.tab === 'month', ym => { st.ym = st.tab === 'month' ? `${ym.slice(0, 4)}${st.ym.slice(4)}` : ym; redraw(); }, st.ym),
    ad_new: () => openEntry(null, { a: id, k: 'e', t: st.ym === C.todayStr().slice(0, 7) ? undefined : `${monthRange(st.ym)[1]} ${C.nowTime()}` }),
    ad_day: t => openEntry(null, { a: id, k: 'e', t: `${t.dataset.d} ${C.nowTime()}` }),
    ad_stat: () => {
      const [from, to] = monthRange(st.ym);
      openSheet(`${a.name} · ${ymLabel(st.ym)}`, () => {
        const list = S.all.filter(r => (r.a === id || linkedChecks.has(r.a)) && r.k === 'e' && inRange(r, from, to));
        const bc = C.byCategory(list, from, to, 'e', []);
        return `<div class="card">${donut(bc.rows, bc.total)}${bc.rows.map(([c, v]) => `<div class="catrow row" style="gap:10px"><span class="pct" style="background:${C.catColor(c)}">${Math.round(v / bc.total * 100)}%</span><span class="grow">${esc(c)}</span><span class="num">${won(v)}</span></div>`).join('') || '<div class="empty">지출이 없어요</div>'}</div>`;
      });
    },
  };
}

function openAdjust(id) {
  const a = S.amap.get(id);
  const b = displayBal(a);
  const isCredit = a.type === 'credit';
  const cur = isCredit ? -b : b;
  openSheet('현재 잔액 맞추기', () => `
    <div class="card">
      <div class="muted">${esc(a.name)} · 지금 앱 계산 ${isCredit ? '결제 예정 금액' : '잔액'}</div>
      <div class="num" style="font-size:20px;font-weight:700;margin-bottom:12px">${won(cur)}원</div>
      <div class="field"><label>실제 ${isCredit ? '결제 예정(미결제) 금액' : '잔액'}</label><input id="adjv" class="amtinput num" inputmode="decimal" placeholder="0"></div>
      <div class="muted" style="margin-bottom:12px">차이만큼 오늘 날짜로 <b>잔액조정</b> 기록이 생겨요. 잔액조정은 통계에 안 들어가요.</div>
      <button class="btn block" data-act="adjustsave" data-id="${id}">맞추기</button>
    </div>`, el => el.querySelector('#adjv').focus());
}

async function doAdjust(id) {
  const a = S.amap.get(id);
  const v = C.evalAmount(document.getElementById('adjv').value);
  if (!Number.isFinite(v)) { toast('금액을 입력해주세요'); return; }
  const target = a.type === 'credit' ? -v : v;
  if (balPending()) { toast('옛날 기록을 다 받은 뒤에 잔액을 맞춰주세요'); return; }
  const diff = target - (S.bal.get(id) || 0);
  if (diff === 0) { toast('이미 맞아요'); closeSheet(); return; }
  closeSheet();
  await saveTx({ id: rid(), t: `${C.todayStr()} ${C.nowTime()}`, k: 'adj', amt: diff, a: id, m: '잔액 맞추기', src: 'app' });
  toast(`잔액조정 ${diff > 0 ? '+' : ''}${won(diff)}원 기록했어요`);
}

// ---------------- 결제 전 카드값 ----------------
const mdLabel = d => `${+d.slice(5, 7)}/${+d.slice(8, 10)}`;
const periodLabel = p => (p[0].slice(8) === '01' && +p[1].slice(8) === C.daysIn(+p[1].slice(0, 4), +p[1].slice(5, 7)) && p[0].slice(0, 7) === p[1].slice(0, 7))
  ? `${+p[0].slice(5, 7)}월 사용분` : `${mdLabel(p[0])}~${mdLabel(p[1])} 사용분`;
const dateSpan = ds => { const u = [...new Set(ds)].sort(); if (!u.length) return ''; return u.length === 1 ? mdLabel(u[0]) : `${mdLabel(u[0])}~${mdLabel(u[u.length - 1])}`; };
function allBills() {
  const rows = [], missing = [];
  for (const a of activeAssets().filter(x => x.type === 'credit')) {
    const b = C.cardBills(S.all, a);
    if (!b) {
      const [f, t] = monthRange(C.todayStr().slice(0, 7));
      if (C.cardUsage(S.all, a.id, [f, t]) !== 0) missing.push(a);
      continue;
    }
    rows.push({ a, b });
  }
  return { rows, missing };
}
function billsCard(compact) {
  const { rows, missing } = allBills();
  if (!rows.length && !missing.length) return '';
  const pend = rows.filter(r => r.b.pending);
  const pendSum = pend.reduce((s, r) => s + r.b.pending.amt, 0);
  const curRows = rows.filter(r => r.b.current.amt !== 0);
  const curSum = curRows.reduce((s, r) => s + r.b.current.amt, 0);
  const pendLbl = pend.length ? `${dateSpan(pend.map(r => r.b.pending.payDate))} 결제 · ${periodLabel(pend[0].b.pending.period)}` : '';
  const curLbl = curRows.length ? `${dateSpan(curRows.map(r => r.b.current.payDate))} 결제 예정 · ${periodLabel(curRows[0].b.current.period)}` : '';
  const detail = rows.filter(r => r.b.pending || r.b.current.amt !== 0).map(r => `<tr><td>${esc(r.a.name)}${r.b.inferred ? '' : ''}</td><td class="num" style="text-align:right">${r.b.pending ? won(r.b.pending.amt) : '-'}</td><td class="num" style="text-align:right">${won(r.b.current.amt)}</td><td class="muted">${r.b.payDay}일${r.b.inferred ? '(추정)' : ''}</td></tr>`).join('');
  return `<div class="card">
    <div class="row between"><h3 style="margin:0">결제 전 카드값</h3><span class="num" style="font-weight:700">${won(pendSum + curSum)}</span></div>
    ${pend.length ? `<div class="row between" style="margin-top:10px"><div><div>결제 대기</div><div class="muted">${pendLbl}${pend.some(r => r.b.pending.overdue) ? ' · 결제일 지남(결제 입력 필요)' : ''}</div></div><div class="num exp" style="font-weight:600">${won(pendSum)}</div></div>` : ''}
    <div class="row between" style="margin-top:10px"><div><div>이번 달 쓰는 중</div><div class="muted">${curLbl || '아직 사용 없음'}</div></div><div class="num exp" style="font-weight:600">${won(curSum)}</div></div>
    ${compact ? '' : `<details style="margin-top:10px"><summary class="muted" style="cursor:pointer">카드별 보기</summary>
      <table class="preview" style="margin-top:6px"><tr><th>카드</th><th style="text-align:right">결제 대기</th><th style="text-align:right">쓰는 중</th><th>결제일</th></tr>${detail}</table></details>`}
    ${missing.length ? `<div class="progress-note">결제일을 몰라서 빠진 카드: ${missing.map(a => esc(a.name)).join(', ')} · 카드 탭 → 설정에서 결제일을 넣어주세요</div>` : ''}
  </div>`;
}

// ---------------- 카드 ----------------
function cardInfo(a) {
  const cs = a.card || {};
  const sd = cs.perfStartDay || 1;
  const today = C.todayStr();
  const cur = C.periodOf(today, sd);
  const prev = C.prevPeriod(cur, sd);
  const prev2 = C.prevPeriod(prev, sd);
  const pCur = C.cardPerformance(S.all, a, cur), pPrev = C.cardPerformance(S.all, a, prev);
  const perfCur = pCur.total, perfPrev = pPrev.total;
  const perfPrev2 = C.cardPerformance(S.all, a, prev2).total;
  const benCur = C.calcBenefits(S.all, a, cur, perfPrev);
  const benPrev = C.calcBenefits(S.all, a, prev, perfPrev2);
  return { cs, cur, prev, perfCur, perfPrev, pCur, pPrev, benCur, benPrev };
}
// ---------- 할부 현황 ----------
const INST_END = /\s\((\d{1,2})\/(\d{1,2})\)\s*$/; // 내용 끝 ' (2/5)' (날짜 메모 'CU(10/31)'는 제외)
function installments() {
  const today = C.todayStr(), groups = new Map();
  for (const r of S.all) {
    if (r.k !== 'e') continue;
    const m = (r.m || '').match(INST_END);
    if (!m) continue;
    const k = +m[1], n = +m[2];
    if (n < 2 || n > 36 || k < 1 || k > n) continue;
    const base = r.m.replace(INST_END, '').trim();
    const key = `${r.a}|${base}|${n}`;
    const g = groups.get(key) || { a: r.a, base, n, recs: [] };
    g.recs.push({ k, amt: r.amt, d: r.t.slice(0, 10) });
    groups.set(key, g);
  }
  const out = [];
  for (const g of groups.values()) {
    const past = g.recs.filter(x => x.d <= today), fut = g.recs.filter(x => x.d > today);
    const lastK = past.length ? Math.max(...past.map(x => x.k)) : 0;
    if (lastK >= g.n) continue;
    const lastPast = past.sort((x, y) => (x.d < y.d ? 1 : -1))[0];
    if (lastPast && C.addMonths(lastPast.d.slice(0, 7), 3) < today.slice(0, 7) && !fut.length) continue; // 오래 끊긴 건 끝난 것으로
    const per = (fut[0] || lastPast || g.recs[0]).amt;
    const remain = g.n - lastK;
    const remainAmt = fut.length ? fut.reduce((t, x) => t + x.amt, 0) + per * Math.max(0, remain - fut.length) : per * remain;
    out.push({ a: g.a, base: g.base, n: g.n, k: lastK, per, remain, remainAmt });
  }
  return out.sort((x, y) => y.remainAmt - x.remainAmt);
}
function instCard() {
  const l = installments();
  if (!l.length) return '';
  const next = l.reduce((t, x) => t + x.per, 0), all = l.reduce((t, x) => t + x.remainAmt, 0);
  return `<div class="card"><div class="row between"><b>할부 현황</b><span class="muted" style="font-size:13px">남은 금액 ${won(all)}원</span></div>
    <div class="row between" style="margin:6px 0 4px"><span class="muted">다음 달 할부금</span><b class="num exp">${won(next)}원</b></div>
    ${l.map(x => `<div class="bsrow" style="padding-left:0;cursor:default"><span style="min-width:0"><div style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(x.base)}</div><div class="muted" style="font-size:12px">${esc(assetName(x.a))} · ${x.k}/${x.n}회 냄 · ${x.remain}회 남음</div></span><span class="num" style="text-align:right">${won(x.per)}<div class="muted" style="font-size:12px">남은 ${won(x.remainAmt)}</div></span></div>`).join('')}
  </div>`;
}

// ---------- 정기결제 찾기 ----------
const REC_CATS = /정기결제|구독|통신|보험|주거|관리비|모바일|적금|연회비|월세|교육/;
function findRecurring() {
  const today = C.todayStr(), ym0 = today.slice(0, 7);
  const months = []; for (let i = 6; i >= 1; i--) months.push(C.addMonths(ym0, -i)); months.push(ym0);
  const from = `${months[0]}-01`;
  const norm = m => (m || '').replace(INST_END, '').replace(/\s+/g, ' ').trim();
  const groups = new Map();
  for (const r of S.all) {
    if (r.k !== 'e' || r.amt <= 0 || r.t.slice(0, 10) < from || INST_END.test(r.m || '')) continue;
    const m = norm(r.m); if (!m) continue;
    const g = groups.get(m) || []; g.push(r); groups.set(m, g);
  }
  const out = [];
  for (const [m, rs] of groups) {
    const byM = new Map();
    for (const r of rs) { const ym = r.t.slice(0, 7); if (!byM.has(ym)) byM.set(ym, r); }
    if (byM.size < 3) continue;
    const list = [...byM.values()];
    const amts = list.map(r => r.amt).sort((a, b) => a - b), med = amts[Math.floor(amts.length / 2)];
    const need = REC_CATS.test(list[list.length - 1].c || '') ? 3 : 4; // 정기결제·통신비 같은 분류는 3달, 나머지는 4달 이상
    const okAmt = list.filter(r => Math.abs(r.amt - med) <= Math.max(100, med * 0.02)); // 거의 같은 금액
    if (okAmt.length < need) continue;
    const days = okAmt.map(r => +r.t.slice(8, 10)).sort((a, b) => a - b), dmed = days[Math.floor(days.length / 2)];
    const okDay = okAmt.filter(r => Math.min(Math.abs(+r.t.slice(8, 10) - dmed), 31 - Math.abs(+r.t.slice(8, 10) - dmed)) <= 3);
    if (okDay.length < need) continue;
    if (rs.length > byM.size * 2) continue; // 한 달에 여러 번 = 정기결제 아님 (점심·커피 등)
    const last = okDay.map(r => r.t.slice(0, 10)).sort().pop();
    const gone = last.slice(0, 7) < C.addMonths(ym0, -1) || (last.slice(0, 7) === C.addMonths(ym0, -1) && +today.slice(8) > dmed + 5);
    const lastRec = okDay.find(r => r.t.slice(0, 10) === last);
    out.push({ m, amt: lastRec.amt, day: dmed, last, gone, a: lastRec.a, c: lastRec.c, n: okDay.length });
  }
  return out.sort((x, y) => y.amt - x.amt);
}
function openRecurring() {
  openSheet('정기결제', () => {
    const l = findRecurring();
    if (!l.length) return '<div class="empty">최근 6개월에서 정기결제로 보이는 지출을 못 찾았어요</div>';
    const on = l.filter(x => !x.gone), off = l.filter(x => x.gone);
    const row = x => `<div class="rvrow" data-act="memodetail" data-v="${esc(x.m)}" style="cursor:pointer"><span style="min-width:0"><div>${esc(x.m)}</div><div class="muted" style="font-size:12px">매달 ${x.day}일쯤 · ${esc(assetName(x.a))}${x.c ? ' · ' + esc(x.c) : ''} · 마지막 ${+x.last.slice(5, 7)}/${+x.last.slice(8, 10)}</div></span><span class="num">${won(x.amt)}</span></div>`;
    return `<div class="card"><div class="row between"><b>매달 나가는 돈</b><b class="num exp">${won(on.reduce((t, x) => t + x.amt, 0))}원</b></div>
      <div class="muted" style="font-size:12px;margin:2px 0 6px">최근 6개월 동안 매달 비슷한 날짜에 같은 금액으로 나간 지출이에요.</div>${on.map(row).join('') || '<div class="muted">없음</div>'}</div>
      ${off.length ? `<div class="card"><b>해지됐을 수도 있어요</b><div class="muted" style="font-size:12px;margin:2px 0 6px">최근 두 달 동안 안 나갔어요.</div>${off.map(row).join('')}</div>` : ''}`;
  });
}

// ---------- 월말 결산 ----------
function openMonthReport(ym0) {
  let ym = ym0 || C.addMonths(C.todayStr().slice(0, 7), -1);
  const el = openSheet('월말 결산', () => {
    const ex = S.cfg.statsExclude;
    const sumOf = (y, k) => { const [f, t] = monthRange(y); return S.all.filter(r => r.k === k && C.isCounted(r, ex) && inRange(r, f, t)).reduce((s, r) => s + r.amt, 0); };
    const pv = C.addMonths(ym, -1);
    const inc = sumOf(ym, 'i'), exp = sumOf(ym, 'e'), pinc = sumOf(pv, 'i'), pexp = sumOf(pv, 'e');
    const diff = (a, b, good) => { const d = a - b; if (!b || !d) return ''; const up = d > 0; return `<span class="${(up === good) ? 'inc' : 'exp'}" style="font-size:12px"> ${up ? '▲' : '▼'}${won(Math.abs(d))}</span>`; };
    const [f, t] = monthRange(ym);
    const list = S.all.filter(r => r.k === 'e' && C.isCounted(r, ex) && inRange(r, f, t));
    const byCat = new Map(), byMemo = new Map();
    for (const r of list) { byCat.set(r.c || '분류 없음', (byCat.get(r.c || '분류 없음') || 0) + r.amt); const m = (r.m || '').trim(); if (m) byMemo.set(m, (byMemo.get(m) || 0) + r.amt); }
    const top = mp => [...mp].sort((a, b) => b[1] - a[1]).slice(0, 5);
    const big = list.filter(r => r.amt > 0).sort((a, b) => b.amt - a.amt)[0];
    const buds = (S.cfg.budgets || []).filter(b => b.amount > 0).map(b => ({ b, spent: list.filter(r => b.cats.includes(r.c)).reduce((s, r) => s + r.amt, 0) }));
    // 카드 혜택 (카드 탭 받은 혜택과 같은 계산)
    let disc = 0, pt = 0;
    for (const a of S.cfg.assets.filter(a => (a.type === 'credit' || a.type === 'check') && ((a.card || {}).benefits || []).length)) {
      const sd = a.card.perfStartDay || 1, per = C.periodOf(`${ym}-15`, sd), pp = C.prevPeriod(per, sd);
      const b = C.calcBenefits(S.all, a, per, C.cardPerformance(S.all, a, pp).total);
      disc += b.total; pt += b.point;
    }
    const cur = ym >= C.todayStr().slice(0, 7);
    return `<div class="row between" style="margin:0 4px 10px"><button class="iconbtn" data-act="mr_nav" data-v="-1">‹</button><b>${ym.slice(0, 4)}년 ${+ym.slice(5)}월${cur ? ' (진행 중)' : ''}</b><button class="iconbtn" data-act="mr_nav" data-v="1" ${cur ? 'disabled style="opacity:.3"' : ''}>›</button></div>
    <div class="card"><div class="rvrow"><span class="muted">수입</span><span class="num inc">${won(inc)}${diff(inc, pinc, true)}</span></div>
      <div class="rvrow"><span class="muted">지출</span><span class="num exp">${won(exp)}${diff(exp, pexp, false)}</span></div>
      <div class="rvrow"><b>남은 돈</b><b class="num ${inc - exp < 0 ? 'exp' : ''}">${won(inc - exp)}</b></div>
      <div class="muted" style="font-size:12px;margin-top:4px">▲▼는 지난달(${+pv.slice(5)}월)과 비교예요.</div></div>
    ${buds.length ? `<div class="card"><b>예산</b>${buds.map(x => { const over = x.spent > x.b.amount; return `<div class="rvrow"><span>${esc(x.b.name)} ${over ? '<span class="exp" style="font-size:12px">넘음</span>' : '<span class="inc" style="font-size:12px">지킴</span>'}</span><span class="num">${won(x.spent)} <span class="muted" style="font-size:12px">/ ${won(x.b.amount)}</span></span></div>`; }).join('')}</div>` : ''}
    ${disc + pt > 0 ? `<div class="card"><div class="row between"><b>카드 혜택</b><b class="num inc">${won(disc + pt)}원</b></div><div class="muted" style="font-size:13px;margin-top:4px">청구할인 ${won(disc)} · 포인트 ${won(pt)} (예상)</div></div>` : ''}
    <div class="card"><b>많이 쓴 분류</b>${top(byCat).map(([c, v]) => `<div class="rvrow"><span>${esc(c)}</span><span class="num">${won(v)} <span class="muted" style="font-size:12px">${exp ? Math.round(v / exp * 100) : 0}%</span></span></div>`).join('') || '<div class="muted">없음</div>'}
      <div class="muted" style="margin:10px 0 2px">많이 쓴 곳</div>${top(byMemo).map(([m, v]) => `<div class="rvrow"><span>${esc(m)}</span><span class="num">${won(v)}</span></div>`).join('') || '<div class="muted">없음</div>'}</div>
    ${big ? `<div class="card"><div class="rvrow"><span class="muted">가장 큰 지출</span><span style="text-align:right"><b class="num">${won(big.amt)}원</b><div class="muted" style="font-size:12px">${+big.t.slice(5, 7)}/${+big.t.slice(8, 10)} · ${esc(big.m || big.c || '')}</div></span></div></div>` : ''}`;
  });
  el._local = { mr_nav: t => { const n = C.addMonths(ym, +t.dataset.v); if (n > C.todayStr().slice(0, 7)) return; ym = n; el.querySelector('.sheetbody').innerHTML = el._draw(); } };
}

// 카드 탭 맨 위: 그 달 받은 혜택 (청구할인·포인트, 부가혜택은 따로)
function benSummaryCard(cards) {
  const off = S.benOff || 0;
  const ym = C.addMonths(C.todayStr().slice(0, 7), off);
  const disc = [], pts = [], perks = [];
  for (const a of cards) {
    const cs = a.card || {};
    if (!(cs.benefits || []).length) continue;
    const sd = cs.perfStartDay || 1;
    const per = C.periodOf(`${ym}-15`, sd);
    const prevPer = C.prevPeriod(per, sd);
    const b = C.calcBenefits(S.all, a, per, C.cardPerformance(S.all, a, prevPer).total);
    if (b.total > 0 || hasKind(cs, 'discount')) {
      // 실제 할인: 그 기간 안(보통 말일)에 마이너스로 적은 '카드할인' = 그 달 사용분 할인
      const real = S.all.filter(r => r.k === 'e' && r.a === a.id && r.amt < 0 && /할인/.test(r.m || '') && r.t.slice(0, 10) >= per[0] && r.t.slice(0, 10) <= per[1]).reduce((t, r) => t - r.amt, 0);
      disc.push({ a, v: b.total, real });
    }
    if (b.point > 0 || hasKind(cs, 'point')) pts.push({ a, v: b.point });
    for (const r of b.rows || []) if ((r.kind || r.b.kind) === 'perk' && r.active && r.amt > 0) perks.push({ a, name: r.b.name, v: r.amt });
  }
  if (!disc.length && !pts.length && !perks.length) return '';
  const sum = l => l.reduce((t, x) => t + x.v, 0);
  const total = sum(disc) + sum(pts);
  const cur = off === 0;
  const line = (x, extra = '') => `<div class="bsrow" data-act="carddetail" data-id="${x.a.id}" data-pv="${off}"><span>${esc(x.a.name)}</span><span class="num">${won(x.v)}${extra}</span></div>`;
  const realTxt = x => (x.real > 0 ? ` <span class="muted">· 실제 ${won(x.real)}</span>` : cur ? '' : ` <span class="muted">· 실제 미입력</span>`);
  const realSum = disc.reduce((t, x) => t + x.real, 0);
  return `<div class="card bscard">
    <div class="row between"><button class="iconbtn" data-act="bsnav" data-v="-1" aria-label="이전 달">‹</button><b>${+ym.slice(5)}월 ${cur ? '혜택 (예상)' : '받은 혜택'}</b><button class="iconbtn" data-act="bsnav" data-v="1" aria-label="다음 달" ${cur ? 'disabled style="opacity:.3"' : ''}>›</button></div>
    <div class="bstotal num">${won(total)}<span>원</span></div>
    ${disc.length ? `<div class="bshead"><span>청구할인</span><span class="num">${won(sum(disc))}${realSum > 0 ? ` <span class="muted">· 실제 ${won(realSum)}</span>` : ''}</span></div>${disc.map(x => line(x, realTxt(x))).join('')}` : ''}
    ${pts.length ? `<div class="bshead"><span>포인트 적립</span><span class="num">${won(sum(pts))}</span></div>${pts.map(x => line(x)).join('')}` : ''}
    ${perks.length ? `<div class="bshead"><span>부가혜택 <span class="muted" style="font-weight:400">(합계 제외)</span></span><span></span></div>${perks.map(x => `<div class="bsrow" data-act="carddetail" data-id="${x.a.id}" data-pv="${off}"><span>${esc(x.name)} <span class="muted">· ${esc(x.a.name)}</span></span><span class="num">${won(x.v)} 상당</span></div>`).join('')}` : ''}
    <div class="muted" style="font-size:12px;margin-top:8px">가계부가 계산한 금액이에요.${disc.length ? ' 실제는 그 달에 적은 카드할인이에요.' : ''}</div>
  </div>`;
}
function hasKind(cs, kind) {
  return (cs.benefits || []).some(b => C.benefitOn(b, cs) && (b.kind || 'discount') === kind && b.type !== 'monthly');
}
function applyPreset(cs, p) {
  return { ...JSON.parse(JSON.stringify(cs || {})), ...presetFields(p, (cs || {}).choices) };
}
async function presetAll() {
  const cards = activeAssets().filter(a => (a.type === 'credit' || a.type === 'check') && !((a.card || {}).benefits || []).length && presetFor(a));
  for (const a of cards) {
    const asset = S.cfg.assets.find(x => x.id === a.id);
    asset.card = applyPreset(asset.card, presetFor(a));
  }
  await saveCfg();
  rebuild(); render();
  toast(`${cards.length}개 카드에 혜택을 채웠어요`);
}
const KIND_NAME = { discount: '할인', point: '적립', perk: '기타 혜택' };
const fmtP = p => `${+p[0].slice(5, 7)}/${+p[0].slice(8)} ~ ${+p[1].slice(5, 7)}/${+p[1].slice(8)}`;

function viewCards() {
  const cards = activeAssets().filter(a => a.type === 'credit' || a.type === 'check');
  const blocks = cards.map(a => {
    const i = cardInfo(a);
    const goals = (i.cs.goals || []).map(Number).filter(Boolean).sort((x, y) => x - y);
    const reached = goals.filter(g => i.perfCur >= g).length;
    const next = goals.find(g => g > i.perfCur);
    const first = goals[0] || 0;
    const done = goals.length && i.perfCur >= first;
    const bills = a.type === 'credit' ? C.cardBills(S.all, a) : null;
    const useAmt = i.pCur.total + i.pCur.excluded.reduce((s, x) => s + x.r.amt, 0);
    const hasBen = (i.cs.benefits || []).length;
    // 결제 금액 (카드 이름 옆)
    const payTxt = bills ? (bills.pending
      ? `<span class="muted">${mdLabel(bills.pending.payDate)} 결제</span> <b class="num exp">${won(bills.pending.amt)}</b>`
      : `<span class="muted">${mdLabel(bills.current.payDate)} 결제</span> <b class="num exp">${won(bills.current.amt)}</b>`) : (a.type === 'credit' ? '<span class="muted">결제일 미설정</span>' : '<span class="muted">체크카드</span>');
    // 실적 칸
    let perfBox;
    if (!goals.length) {
      perfBox = `<div class="ctile gray"><div class="row between"><span>이번 달 이용</span><b class="num">${won(useAmt)}</b></div><div class="cbsub">실적 조건 없음</div></div>`;
    } else {
      const goal = next || goals[goals.length - 1];
      const pct = Math.min(100, i.perfCur / (done ? (next || goal) : first) * 100);
      const sub = !done ? `${won(first - i.perfCur)}원 더 쓰면 달성` : next ? `다음 구간(${next % 10000 === 0 ? next / 10000 + "만" : won(next)})까지 ${won(next - i.perfCur)}원` : '최고 구간 달성';
      perfBox = `<div class="ctile ${done ? 'ok' : 'blue'}">
        <div class="row between"><span>${done ? '✓ 실적 달성' : '실적'}${done && goals.length > 1 ? ` · ${reached}구간` : ''}</span><span class="num"><b>${won(i.perfCur)}</b> / ${won(done ? (next || goal) : first)}</span></div>
        <div class="cbar"><i style="width:${pct}%"></i></div>
        <div class="cbsub">${sub}${useAmt !== i.perfCur ? ` · 이용 ${won(useAmt)}` : ''}</div></div>`;
    }
    // 아래 두 칸
    const disc = hasKind(i.cs, 'discount'), pt = hasKind(i.cs, 'point');
    const benTile = disc || pt ? `<div class="ctile ok"><div class="cbsub">예상 ${disc && pt ? '할인·적립' : disc ? '할인' : '적립'}</div><div class="cbig num">${won((disc ? i.benCur.total : 0) + (pt ? i.benCur.point : 0))}</div><div class="cbsub">지난달 ${won((disc ? i.benPrev.total : 0) + (pt ? i.benPrev.point : 0))}</div></div>`
      : `<div class="ctile gray"><div class="cbsub">혜택</div><div class="cbig" style="font-size:14px">${hasBen ? '정액 혜택만' : '아직 없음'}</div><div class="cbsub">${hasBen ? '내역에서 보기' : '설정에서 넣기'}</div></div>`;
    const prevTile = `<div class="ctile gray"><div class="cbsub">지난 ${goals.length ? '실적' : '이용'}</div><div class="cbig num">${won(goals.length ? i.perfPrev : i.pPrev.total + i.pPrev.excluded.reduce((s, x) => s + x.r.amt, 0))}</div><div class="cbsub">${fmtP(i.prev)}</div></div>`;
    // 결제일 즈음에만 결제·할인 입력 버튼
    const pd = Number(i.cs.payDay) || (bills && bills.payDay) || 0;
    const td = +C.todayStr().slice(8);
    const nearPay = !!(bills && (bills.pending || (pd && Math.min(Math.abs(td - pd), 31 - Math.abs(td - pd)) <= 3)));
    const bak = !hasBen && ((S.cardBak || {})[a.id]?.card?.benefits || []).length;
    const btns = [
      bak ? `<button class="btn sm" data-act="cardset" data-id="${a.id}">예전 혜택 되살리기</button>` : '',
      nearPay && disc ? `<button class="btn sm sub" data-act="carddiscount" data-id="${a.id}">카드할인 입력</button>` : '',
      nearPay && a.type === 'credit' ? `<button class="btn sm sub" data-act="cardpay" data-id="${a.id}">카드값 결제 입력</button>` : '',
    ].filter(Boolean).join('');
    return `<div class="card ccard" data-act="carddetail" data-id="${a.id}">
      <div class="row between" style="align-items:baseline"><div class="row" style="gap:6px;min-width:0"><b class="cname">${esc(a.name)}</b><button class="cset" data-act="cardset" data-id="${a.id}" aria-label="${esc(a.name)} 설정">⚙︎ 설정</button></div><div style="white-space:nowrap">${payTxt}</div></div>
      ${perfBox}
      <div class="cgrid">${benTile}${prevTile}</div>
      ${btns ? `<div class="row" style="gap:6px;margin-top:10px;flex-wrap:wrap">${btns}</div>` : ''}
    </div>`;
  }).join('');
  const fillable = cards.filter(a => !((a.card || {}).benefits || []).length && presetFor(a));
  const fillCard = fillable.length ? `<div class="card"><div class="row between"><b>카드 혜택 미리 채우기</b></div>
    <div class="muted" style="margin-top:6px">${fillable.map(a => `${esc(a.name)} → ${esc(presetFor(a).name)}`).join('<br>')}</div>
    <button class="btn block" style="margin-top:10px" data-act="presetall">한 번에 채우기</button></div>` : '';
  const todayD = +C.todayStr().slice(8);
  const checks = cards.map(a => {
    const cs = a.card || {};
    if (!(cs.goals || []).length) return null;
    const i = cardInfo(a);
    const pay = Number(cs.payDay) || C.inferPayDay(S.all, a.id) || 1;
    if (todayD < pay || !i.pPrev.pending) return null;
    return `<div class="row between" style="margin-top:8px"><span>${esc(a.name)} · ${+i.prev[0].slice(5, 7)}월분 실적 확인 ${i.pPrev.pending}건</span><button class="btn sm sub" data-act="carddetail" data-id="${a.id}" data-pv="prev">확인</button></div>`;
  }).filter(Boolean);
  const checkCard = checks.length ? `<div class="card" style="background:var(--accent-soft)"><b>결제일 실적 확인</b>${checks.join('')}</div>` : '';
  return `<div class="top"><h1>카드</h1></div><div class="wrap">${checkCard}${benSummaryCard(cards)}${instCard()}${billsCard(false)}${fillCard}${blocks || '<div class="empty">사용 중인 카드가 없어요. 자산 관리에서 카드를 추가하세요.</div>'}</div>`;
}

function openCardDetail(id, pv0) {
  const a = S.amap.get(id);
  let off = pv0 === 'prev' ? -1 : Math.min(0, Number(pv0) || 0); // 0 = 이번 기간, -1 = 지난 기간 ...
  const view = () => {
    const i = cardInfo(a);
    const sd = i.cs.perfStartDay || 1;
    let per = i.cur;
    for (let k = 0; k < -off; k++) per = C.prevPeriod(per, sd);
    const prevPer = C.prevPeriod(per, sd);
    const perf = C.cardPerformance(S.all, a, per);
    const prevPerf = C.cardPerformance(S.all, a, prevPer).total;
    const ben = C.calcBenefits(S.all, a, per, prevPerf);
    return { i, per, perf, prevPerf, ben };
  };
  const el = live(openSheet(`${a.name} 실적`, () => {
    const { i, per, perf, prevPerf, ben } = view();
    const benRow = r => {
      const lim = r.b.type === 'monthly' ? '' : r.maxCount ? ` · 월 ${r.maxCount}회` : r.cap ? '' : ' · 한도 없음';
      const tag = r.active ? '' : ' <span class="tag" style="background:var(--line);color:var(--sub)">전월실적 미달</span>';
      const sub = r.b.type === 'monthly' ? (r.active ? '이번 달 받음' : '') : `${r.count}건 해당${r.base ? ` · ${won(r.base)}원` : ''}${lim}`;
      return `<div class="catrow"><div class="row between"><span>${esc(r.b.name || '혜택')}${tag}</span><span class="num">${won(r.amt)}${r.cap > 0 ? ` <span class="muted">/ ${won(r.cap)}</span>` : ''}</span></div><div class="muted">${sub}</div>${r.b.desc ? `<div class="muted" style="font-size:12px;margin-top:2px">대상: ${esc(r.b.desc)}</div>` : ''}</div>`;
    };
    const groups = ['discount', 'point', 'perk'].map(k => {
      const rows = ben.rows.filter(r => r.kind === k);
      if (!rows.length) return '';
      const sum = k === 'discount' ? ben.total : k === 'point' ? ben.point : ben.perk;
      return `<div class="row between" style="margin-top:6px"><b>${KIND_NAME[k]}</b><span class="num"><b>${won(sum)}</b></span></div>${rows.map(benRow).join('')}`;
    }).join('');
    const chosen = (i.cs.groups || []).map(g => { const o = g.options.find(o => String(o.v) === String((i.cs.choices || {})[g.id])); return `${esc(g.label)}: ${o ? esc(o.label) : '선택 안 함'}`; }).join('<br>');
    return `${perfSection(a, i, per, perf, off)}${groups ? `<div class="card"><h3>혜택 (${fmtP(per)})</h3><div class="muted">전월 실적 ${won(prevPerf)}원 기준${ben.capped ? ` · 월 합계 한도 ${won(i.cs.totalCap)}원 적용` : ''}</div>${(CARD_PRESETS.find(p => p.id === i.cs.preset) || {}).exNote ? `<div class="muted" style="margin-top:4px">${esc(CARD_PRESETS.find(p => p.id === i.cs.preset).exNote)}</div>` : ''}${chosen ? `<div class="muted" style="margin-top:4px">${chosen}</div>` : ''}${groups}</div>` : ''}
      <div class="card"><h3>실적 인정 ${perf.items.length}건 · ${won(perf.total)}원</h3>
        ${[...perf.items].sort((x, y) => (x.t < y.t ? 1 : -1)).map(r => `<div class="catrow"><div class="row between"><span data-act="edit" data-id="${r.id}" style="cursor:pointer">${esc(r.m || r.c || '')}</span><span class="num">${won(r.amt)}</span></div>
          <div class="row between"><span class="muted">${r.t.slice(5, 10).replace('-', '/')} · ${esc(r.c || '')}${r.pf === 'in' ? ' · 직접 넣음' : ''}</span><button class="btn sm sub" style="white-space:nowrap" data-act="pfok" data-id="${r.id}">빼기</button></div></div>`).join('') || '<div class="muted">없어요</div>'}
      </div>`;
  }));
  const mark = async (tid, how) => {
    const r = S.all.find(x => x.id === tid);
    if (!r) return;
    const n = { ...r, tags: (r.tags || []).filter(t => t !== '실적제외') };
    delete n.pf;
    if (how === 'out') n.tags.push('실적제외');
    if (how === 'in') n.pf = 'in';
    if (!n.tags.length) delete n.tags;
    await saveTx(n, r);
  };
  el._local = {
    pfmon: t => { off = Math.min(0, off + Number(t.dataset.v)); el.querySelector('.sheetbody').innerHTML = el._draw(); },
    pfok: t => mark(t.dataset.id, 'out'),
    pfin: t => mark(t.dataset.id, 'in'),
    pfreset: t => mark(t.dataset.id, 'auto'),
    pfallok: async () => {
      const { perf } = view();
      for (const x of perf.excluded.filter(x => !x.confirmed)) await mark(x.r.id, 'out');
      toast('제외 후보를 모두 확정했어요');
    },
  };
}
function perfSection(a, i, per, perf, off) {
  const exSum = perf.excluded.reduce((s, x) => s + x.r.amt, 0);
  const pending = perf.excluded.filter(x => !x.confirmed);
  const done = perf.excluded.filter(x => x.confirmed);
  const forced = perf.items.filter(r => r.pf === 'in');
  const note = (CARD_PRESETS.find(p => p.id === i.cs.preset) || {}).perfNote;
  const exRow = (x, btns) => `<div class="catrow"><div class="row between"><span>${esc(x.r.m || x.r.c || '')}</span><span class="num">${won(x.r.amt)}</span></div>
    <div class="row between"><span class="muted">${x.r.t.slice(5, 10).replace('-', '/')} · ${esc(x.reason)}</span><span class="row" style="gap:6px">${btns}</span></div></div>`;
  const goals = (i.cs.goals || []).map(Number).filter(Boolean).sort((x, y) => x - y);
  const goal = goals.find(g => g > perf.total) || goals[goals.length - 1] || 0;
  return `<div class="card">
    <div class="row between" style="margin-bottom:6px"><button class="iconbtn" data-act="pfmon" data-v="-1">‹</button>
      <div style="text-align:center"><b>${+per[0].slice(0, 4)}년 ${+per[0].slice(5, 7)}월${off === 0 ? ' (이번 달)' : ''}</b><div class="muted" style="font-size:12px">${fmtP(per)}</div></div>
      <button class="iconbtn" data-act="pfmon" data-v="1" style="${off === 0 ? 'visibility:hidden' : ''}">›</button></div>
    <div class="row between" style="margin-top:6px"><span>이용금액 (전체)</span><span class="num">${won(perf.total + exSum)}원 · ${perf.items.length + perf.excluded.length}건</span></div>
    <div class="row between" style="margin-top:4px"><b>실적 인정</b><span class="num"><b>${won(perf.total)}원</b>${goal ? ` <span class="muted">/ ${won(goal)}</span>` : ''}</span></div>
    <div class="row between"><span class="muted">실적 제외</span><span class="num muted">${won(exSum)}원 · ${perf.excluded.length}건</span></div>
    ${pending.length ? `<div class="muted" style="margin-top:4px">확인 안 한 후보 ${pending.length}건은 일단 빼고 계산했어요.</div>` : ''}
    ${note ? `<div class="muted" style="font-size:12px;margin-top:6px">${esc(note)}</div>` : ''}
  </div>
  ${pending.length ? `<div class="card"><div class="row between"><h3 style="margin:0">제외 후보 ${pending.length}건</h3><button class="btn sm" style="white-space:nowrap" data-act="pfallok">모두 빼기</button></div>
    ${pending.map(x => exRow(x, `<button class="btn sm sub" style="white-space:nowrap" data-act="pfok" data-id="${x.r.id}">빼기</button><button class="btn sm sub" style="white-space:nowrap" data-act="pfin" data-id="${x.r.id}">넣기</button>`)).join('')}</div>` : ''}
  ${done.length ? `<details class="card"><summary><b>확정한 제외 ${done.length}건</b> <span class="muted">${won(done.reduce((s, x) => s + x.r.amt, 0))}원</span></summary>
    ${done.map(x => exRow(x, `<button class="btn sm sub" style="white-space:nowrap" data-act="pfin" data-id="${x.r.id}">넣기</button>`)).join('')}</details>` : ''}
  ${forced.length ? `<details class="card"><summary><b>직접 실적에 넣은 것 ${forced.length}건</b></summary>
    ${forced.map(r => exRow({ r, reason: '직접 넣음' }, `<button class="btn sm sub" style="white-space:nowrap" data-act="pfreset" data-id="${r.id}">자동으로</button>`)).join('')}</details>` : ''}`;
}


function openCardSettings(id) {
  const a = S.amap.get(id);
  const cs = JSON.parse(JSON.stringify(a.card || {}));
  cs.benefits = cs.benefits || [];
  const banks = activeAssets().filter(x => ['bank', 'cash', 'pay'].includes(x.type));
  const inferred = C.inferPayDay(S.all, id);
  const tpv = t => (Array.isArray(t) ? { p: t[0], v: t[1] } : t);
  const tiersTxt = t => (t || []).map(tpv).map(x => `${x.p}:${x.v}`).join(', ');
  const parseTiers = v => String(v || '').split(',').map(x => x.split(':').map(y => C.evalAmount(y.trim()))).filter(x => x.length === 2 && x.every(Number.isFinite)).map(([p, v]) => ({ p, v }));
  const grpLabel = b => {
    const g = (cs.groups || []).find(g => g.id === b.group);
    const o = g && g.options.find(o => String(o.v) === String(b.choice));
    return g ? `${g.label}: ${o ? o.label : b.choice} 선택 시` : '';
  };
  const opened = new Set(); // 펼친 혜택
  const catOpen = new Set(); // 분류 칩 펼친 혜택
  let optOpen = false, offOpen = false;
  const wonS = v => won(Number(v) || 0);
  const kr = v => { v = Number(v) || 0; return v >= 10000 && v % 10000 === 0 ? `${v / 10000}만` : v >= 1000 && v < 10000 && v % 1000 === 0 ? `${v / 1000}천` : won(v); };
  const benSummary = b => {
    const kw = (b.kind || 'discount') === 'point' ? '적립' : (b.kind === 'perk' ? '' : '할인');
    const parts = [];
    const nm = String(b.name || '');
    const valTxt = b.type === 'monthly' ? `매달 ${kr(b.value)}원 상당` : b.type === 'fixed' ? `${won(Number(b.value) || 0)}원 ${kw}` : `${b.value ?? '?'}% ${kw}`;
    if (!(b.type === 'rate' && nm.includes(`${b.value}%`)) && !(b.type === 'fixed' && nm.includes(won(Number(b.value) || 0)))) parts.push(valTxt.trim());
    if ((b.capTiers || []).length) parts.push(`월 ${b.capTiers.map(t => kr(Array.isArray(t) ? t[1] : t.v)).join('/')}원`);
    else if (Number(b.cap) > 0) parts.push(`월 ${kr(b.cap)}원`);
    if ((b.countTiers || []).length) parts.push(`월 ${b.countTiers.map(t => (Array.isArray(t) ? t[1] : t.v)).join('/')}회`);
    else if (Number(b.maxCount) > 0) parts.push(`월 ${b.maxCount}회`);
    if (b.type === 'rate' && !(b.capTiers || []).length && !(Number(b.cap) > 0)) parts.push('한도 없음');
    if (Number(b.minAmt) > 0) parts.push(`${kr(b.minAmt)}원 이상 결제`);
    if (Number(b.minPerf) > 0) parts.push(`실적 ${kr(b.minPerf)}원↑`);
    if (b.base) parts.push('나머지 전부');
    if (b.perfEx) parts.push('받으면 실적 제외');
    return parts.join(' · ');
  };
  const benHtml = (b, idx) => {
    const off = !C.benefitOn(b, cs);
    const open = opened.has(idx);
    const head = `<div class="row between" data-act="bentoggle" data-i="${idx}" style="cursor:pointer;gap:8px">
        <div style="min-width:0"><b>${esc(b.name || `혜택 ${idx + 1}`)}</b><div class="muted" style="font-size:13px;margin-top:2px">${esc(benSummary(b))}</div></div>
        <span class="muted" style="flex:none">${open ? '접기 ▴' : '고치기 ▾'}</span></div>
      ${b.desc ? `<div class="muted" style="font-size:12px;margin-top:4px;${open ? '' : 'display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden'}">${esc(b.desc)}</div>` : ''}`;
    if (!open) return `<div class="catrow" data-benrow="${idx}">${head}</div>`;
    const cats = b.cats || [];
    return `<div class="catrow" data-ben="${idx}">${head}
      <div style="margin-top:8px;padding:10px;border:1px solid var(--line);border-radius:12px">
      <div class="field"><label>이름</label><input data-k="name" value="${esc(b.name || '')}" placeholder="예: 커피 10% 할인"></div>
      <div class="grid2">
        <div class="field"><label>방식</label><select data-k="type"><option value="rate" ${!b.type || b.type === 'rate' ? 'selected' : ''}>%</option><option value="fixed" ${b.type === 'fixed' ? 'selected' : ''}>건당 정액(원)</option><option value="monthly" ${b.type === 'monthly' ? 'selected' : ''}>매달 고정(원)</option></select></div>
        <div class="field"><label>값</label><input data-k="value" inputmode="decimal" value="${esc(b.value ?? '')}"></div>
        <div class="field"><label>월 한도 (원)</label><input data-k="cap" inputmode="decimal" value="${esc(b.cap ?? '')}" placeholder="${(b.capTiers || []).length ? '구간별 (더 자세히)' : '없으면 비움'}"></div>
        <div class="field"><label>월 횟수</label><input data-k="maxCount" inputmode="numeric" value="${esc(b.maxCount ?? '')}" placeholder="${(b.countTiers || []).length ? '구간별 (더 자세히)' : '없으면 비움'}"></div>
      </div>
      <div class="field"><label>내용 키워드 (쉼표로 구분)</label><input data-k="keywords" value="${esc(b.keywords || '')}" placeholder="예: 스타벅스, 투썸"></div>
      <div class="field"><label>분류</label>
        <div class="row between"><span class="muted">${cats.length ? esc(cats.join(', ')) : '안 고름 (키워드로만 찾아요)'}</span><button class="link" data-act="bencatopen" data-i="${idx}">${catOpen.has(idx) ? '닫기' : '분류로 고르기'}</button></div>
        ${catOpen.has(idx) ? `<div class="chips" style="margin-top:6px">${S.cfg.categories.expense.map(c => `<button class="chip ${cats.includes(c) ? 'on' : ''}" data-act="bencat" data-i="${idx}" data-v="${esc(c)}">${esc(c)}</button>`).join('')}</div>` : ''}
      </div>
      <details><summary class="muted" style="cursor:pointer">더 자세히</summary>
        <div class="grid2">
          <div class="field"><label>종류</label><select data-k="kind"><option value="discount" ${(b.kind || 'discount') === 'discount' ? 'selected' : ''}>할인</option><option value="point" ${b.kind === 'point' ? 'selected' : ''}>적립</option><option value="perk" ${b.kind === 'perk' ? 'selected' : ''}>기타 혜택</option></select></div>
          <div class="field"><label>필요 전월실적 (원)</label><input data-k="minPerf" inputmode="decimal" value="${esc(b.minPerf ?? '')}" placeholder="없으면 비움"></div>
          <div class="field"><label>건당 최소 금액</label><input data-k="minAmt" inputmode="decimal" value="${esc(b.minAmt ?? '')}" placeholder="없으면 비움"></div>
          <div class="field"><label>나머지 전부</label><select data-k="base"><option value="">아니요</option><option value="1" ${b.base ? 'selected' : ''}>네</option></select></div>
        </div>
        <div class="field"><label>이 혜택을 받은 결제는 실적에서 빼기</label><select data-k="perfEx"><option value="">아니요 (실적에 들어감)</option><option value="1" ${b.perfEx ? 'selected' : ''}>네 (카드사가 실적에서 뺌)</option></select></div>
        <div class="field"><label>실적 구간별 한도 (실적:한도, 쉼표)</label><input data-k="capTiers" value="${esc(tiersTxt(b.capTiers))}" placeholder="예: 300000:2000, 600000:4000"></div>
        <div class="field"><label>실적 구간별 횟수 (실적:횟수, 쉼표)</label><input data-k="countTiers" value="${esc(tiersTxt(b.countTiers))}" placeholder="예: 300000:1, 600000:2"></div>
        <div class="field"><label>빼는 내용 키워드 (쉼표)</label><input data-k="exKeywords" value="${esc(b.exKeywords || '')}" placeholder="예: 쿠팡이츠"></div>
      </details>
      <div class="row between" style="margin-top:8px"><span class="muted">${b.group ? esc(grpLabel(b)) : ''}</span><button class="link exp" data-act="bendel" data-i="${idx}">이 혜택 삭제</button></div>
      </div></div>`;
  };
  const ruleOpen = new Set(), ruleCat = new Set();
  const ruleSummary = r => {
    const p = [];
    if ((r.cats || []).length) p.push(`분류: ${r.cats.join(', ')}`);
    if (String(r.keywords || '').trim()) p.push(`내용: ${r.keywords}`);
    if (r.inst) p.push("내용에 '(1/5)' 같은 할부 표시");
    if (String(r.exKeywords || '').trim()) p.push(`빼고: ${r.exKeywords}`);
    return p.join(' · ') || '조건 없음';
  };
  const rulesHtml = () => {
    cs.perfRules = cs.perfRules || [];
    const exB = (cs.benefits || []).filter(b => b.perfEx && C.benefitOn(b, cs));
    return `<div class="card"><div class="row between"><h3 style="margin:0">실적에서 자동으로 빼는 것</h3><button class="btn sm sub" data-act="ruleadd">+ 규칙</button></div>
      <div class="muted" style="font-size:12px;margin-top:4px">여기 걸리는 결제는 '제외 후보'로 빠져요. 결제 하나하나는 실적 내역에서 빼기·넣기로 바꿀 수 있어요.</div>
      ${cs.perfRules.map((r, i) => {
        const open = ruleOpen.has(i);
        return `<div class="catrow" ${open ? `data-rule="${i}"` : ''} style="${r.off ? 'opacity:.55' : ''}">
          <div class="row" style="gap:10px;align-items:flex-start">
            <button class="cbox ${r.off ? '' : 'on'}" data-act="ruletog" data-i="${i}" style="flex:none;margin-top:2px" title="켜기/끄기">${r.off ? '' : '✓'}</button>
            <div class="grow" style="min-width:0" data-act="ruleopen" data-i="${i}"><b>${esc(r.reason || `규칙 ${i + 1}`)}</b><div class="muted" style="font-size:12px;margin-top:2px">${esc(ruleSummary(r))}</div></div>
            <span class="muted" style="flex:none" data-act="ruleopen" data-i="${i}">${open ? '접기 ▴' : '고치기 ▾'}</span></div>
          ${open ? `<div style="margin-top:8px;padding:10px;border:1px solid var(--line);border-radius:12px">
            <div class="field"><label>이름 (후보 옆에 이유로 보여요)</label><input data-rk="reason" value="${esc(r.reason || '')}" placeholder="예: 상품권 구매"></div>
            <div class="field"><label>내용 키워드 (쉼표)</label><input data-rk="keywords" value="${esc(r.keywords || '')}" placeholder="예: 상품권, 컬쳐랜드"></div>
            <div class="field"><label>빼는 키워드 (이게 있으면 안 걸림)</label><input data-rk="exKeywords" value="${esc(r.exKeywords || '')}" placeholder="예: 전기차"></div>
            <div class="field"><label>분류</label><div class="row between"><span class="muted">${(r.cats || []).length ? esc(r.cats.join(', ')) : '안 고름'}</span><button class="link" data-act="rulecatopen" data-i="${i}">${ruleCat.has(i) ? '닫기' : '분류로 고르기'}</button></div>
              ${ruleCat.has(i) ? `<div class="chips" style="margin-top:6px">${S.cfg.categories.expense.map(c => `<button class="chip ${(r.cats || []).includes(c) ? 'on' : ''}" data-act="rulecat" data-i="${i}" data-v="${esc(c)}">${esc(c)}</button>`).join('')}</div>` : ''}</div>
            <label class="row" style="gap:8px;margin:6px 0"><input type="checkbox" data-rk="inst" ${r.inst ? 'checked' : ''} style="width:auto"> 내용에 '(1/5)' 같은 할부 표시가 있으면 걸기</label>
            <div style="text-align:right"><button class="link exp" data-act="ruledel" data-i="${i}">이 규칙 삭제</button></div>
          </div>` : ''}</div>`;
      }).join('') || '<div class="muted" style="padding:8px 0">규칙이 없어요</div>'}
      <div class="muted" style="font-size:12px;margin-top:8px">혜택을 받으면 실적에서 빠지는 혜택: ${exB.length ? esc(exB.map(b => b.name).join(', ')) : '없음'} <span>(혜택 → 고치기 → 더 자세히에서 바꿔요)</span></div>
    </div>`;
  };
  const sugg = presetFor(a);
  const pre = CARD_PRESETS.find(p => p.id === cs.preset) || null;
  const groupsHtml = () => (cs.groups || []).length ? `<div class="card"><h3>내가 고른 혜택</h3>${cs.groups.map(g => `<div class="field"><label>${esc(g.label)}</label><select data-grp="${esc(g.id)}" data-act-change="grp"><option value="">선택 안 함</option>${g.options.map(o => `<option value="${esc(o.v)}" ${String((cs.choices || {})[g.id]) === String(o.v) ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select></div>`).join('')}<div class="muted">카드사 앱에서 바꾸면 여기서도 같이 바꿔주세요.</div></div>` : '';
  const draw = () => {
    const idxs = cs.benefits.map((b, i) => i);
    const on = idxs.filter(i => C.benefitOn(cs.benefits[i], cs));
    const offs = idxs.filter(i => !C.benefitOn(cs.benefits[i], cs));
    const bak = (S.cardBak || {})[id];
    const bakOk = !cs.benefits.length && bak && bak.card && (bak.card.benefits || []).length;
    return `
    ${bakOk ? `<div class="card" style="border:1px solid var(--accent)"><b>예전에 저장한 혜택이 있어요</b><div class="muted" style="margin-top:4px">${esc(bak.at || '')} 저장 · 혜택 ${bak.card.benefits.length}개 (${bak.card.benefits.slice(0, 3).map(b => esc(b.name)).join(', ')}${bak.card.benefits.length > 3 ? ' …' : ''})</div><button class="btn block" data-act="bakrestore" style="margin-top:10px">되살리기</button><div class="muted" style="margin-top:6px">되살린 뒤 아래 '저장'을 눌러야 반영돼요.</div></div>` : ''}
    ${groupsHtml()}
    <div class="card"><div class="row between"><h3 style="margin:0">혜택 ${on.length}개</h3><button class="btn sm sub" data-act="presetpick">혜택 불러오기</button></div>
      ${pre ? `<div class="muted" style="font-size:13px;margin-top:6px">${esc(pre.name)} 기준${pre.note ? ` · ${esc(pre.note)}` : ''}</div>` : (sugg && !cs.benefits.length ? `<div class="muted" style="margin-top:6px">추천: ${esc(sugg.name)} — '혜택 불러오기'로 채울 수 있어요</div>` : '')}
      <div style="margin-top:6px">${on.map(i => benHtml(cs.benefits[i], i)).join('') || '<div class="muted" style="padding:8px 0">아직 혜택이 없어요</div>'}</div>
      <button class="btn sub block" data-act="benadd" style="margin-top:10px">+ 혜택 추가</button>
      ${offs.length ? `<details${offOpen ? ' open' : ''} data-det="off" style="margin-top:10px"><summary class="muted" style="cursor:pointer">안 쓰는 혜택 ${offs.length}개 (고르지 않은 옵션)</summary><div style="opacity:.6">${offs.map(i => benHtml(cs.benefits[i], i)).join('')}</div></details>` : ''}
      <details${optOpen ? ' open' : ''} data-det="opt" style="margin-top:10px"><summary class="muted" style="cursor:pointer">혜택 계산 옵션 (빼는 분류·키워드, 합계 한도)</summary>
        <div class="field" style="margin-top:8px"><label>혜택 계산에서 빼는 분류</label><div class="muted">${(cs.exCats || []).length ? esc(cs.exCats.join(', ')) : '없음'}</div><div class="chips" style="margin-top:6px">${S.cfg.categories.expense.map(c => `<button class="chip ${(cs.exCats || []).includes(c) ? 'on' : ''}" data-act="cardexcat" data-v="${esc(c)}">${esc(c)}</button>`).join('')}</div></div>
        <div class="field"><label>혜택 계산에서 빼는 내용 키워드 (쉼표)</label><input id="cs_exk" value="${esc(cs.exKeywords || '')}" placeholder="예: 티머니, 상품권"></div>
        <div class="field"><label>모든 혜택 합계 월 한도 (원)</label><input id="cs_tc" inputmode="decimal" value="${esc(cs.totalCap ?? '')}" placeholder="없으면 비움"></div>
      </details>
    </div>
    ${rulesHtml()}
    <div class="card"><h3>카드 기본 설정</h3>
      <div class="grid2">
        <div class="field"><label>실적 기간 시작일</label><input id="cs_sd" inputmode="numeric" value="${esc(cs.perfStartDay || 1)}"><div class="muted">1이면 매월 1일~말일</div></div>
        <div class="field"><label>결제일</label><input id="cs_pd" inputmode="numeric" value="${esc(cs.payDay || '')}" placeholder="${inferred ? `자동: ${inferred}일` : '예: 14'}"><div class="muted">${inferred ? `비우면 ${inferred}일 (지난 결제 기준)` : '매달 결제되는 날'}</div></div>
      </div>
      ${a.type === 'credit' ? `<div class="field"><label>이용 기간 시작일</label><input id="cs_bs" inputmode="numeric" value="${esc(cs.billStartDay || 1)}"><div class="muted">1이면 전월 1일~말일 사용분이 결제일에 나가요</div></div>` : ''}
      <div class="field"><label>결제 계좌</label><select id="cs_acc"><option value="">선택 안 함</option>${banks.map(b => `<option value="${b.id}" ${cs.payAccount === b.id ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select></div>
      <div class="field"><label>실적 구간 (원, 쉼표로 여러 개)</label><input id="cs_goals" value="${esc((cs.goals || []).join(', '))}" placeholder="예: 300000, 700000"></div>
    </div>
    <button class="btn block" data-act="cardsave" data-id="${id}">저장</button>`;
  };
  const el = openSheet(`${a.name} 설정`, draw);
  const readForm = () => {
    cs.perfStartDay = Math.max(1, Math.min(28, parseInt(el.querySelector('#cs_sd').value, 10) || 1));
    cs.payDay = parseInt(el.querySelector('#cs_pd').value, 10) || null;
    if (el.querySelector('#cs_bs')) cs.billStartDay = Math.max(1, Math.min(28, parseInt(el.querySelector('#cs_bs').value, 10) || 1));
    cs.payAccount = el.querySelector('#cs_acc').value || null;
    cs.goals = el.querySelector('#cs_goals').value.split(',').map(x => C.evalAmount(x)).filter(x => Number.isFinite(x) && x > 0);
    const exk = el.querySelector('#cs_exk'); if (exk) cs.exKeywords = exk.value.trim() || null;
    const tc = el.querySelector('#cs_tc'); if (tc) cs.totalCap = tc.value.trim() === '' ? null : C.evalAmount(tc.value);
    el.querySelectorAll('[data-grp]').forEach(sel => { cs.choices = cs.choices || {}; cs.choices[sel.dataset.grp] = sel.value || null; });
    el.querySelectorAll('[data-ben]').forEach(box => {
      const b = cs.benefits[+box.dataset.ben];
      box.querySelectorAll('[data-k]').forEach(inp => {
        const k = inp.dataset.k;
        let v = inp.value.trim();
        if (['value', 'cap', 'minPerf', 'maxCount', 'minAmt'].includes(k)) v = v === '' ? null : Number(String(v).replace(/,/g, ''));
        if (k === 'capTiers' || k === 'countTiers') { v = parseTiers(v); if (!v.length) v = null; }
        if (k === 'base' || k === 'perfEx') v = !!v;
        b[k] = v;
      });
    });
    el.querySelectorAll('[data-rule]').forEach(box => {
      cs.perfRulesCustom = true;
      const r = cs.perfRules[+box.dataset.rule];
      box.querySelectorAll('[data-rk]').forEach(inp => {
        const k = inp.dataset.rk;
        if (inp.type === 'checkbox') r[k] = inp.checked;
        else r[k] = inp.value.trim();
      });
    });
  };
  const keepDet = () => { const o = el.querySelector('[data-det=opt]'); if (o) optOpen = o.open; const f = el.querySelector('[data-det=off]'); if (f) offOpen = f.open; };
  const redraw = () => { readForm(); keepDet(); const b = el.querySelector('.sheetbody'); const st = b.scrollTop; b.innerHTML = draw(); b.scrollTop = st; };
  el.addEventListener('change', e => { if (e.target.matches('[data-grp]')) redraw(); });
  el._local = {
    bentoggle: t => { if (t.closest('input,select,button:not([data-act=bentoggle])')) return; const i = +t.dataset.i; readForm(); opened.has(i) ? opened.delete(i) : opened.add(i); redraw(); },
    ruletog: t => { readForm(); cs.perfRulesCustom = true; const r = cs.perfRules[+t.dataset.i]; r.off = !r.off; redraw(); },
    ruleopen: t => { readForm(); const i = +t.dataset.i; ruleOpen.has(i) ? ruleOpen.delete(i) : ruleOpen.add(i); redraw(); },
    rulecatopen: t => { readForm(); const i = +t.dataset.i; ruleCat.has(i) ? ruleCat.delete(i) : ruleCat.add(i); redraw(); },
    rulecat: t => { readForm(); cs.perfRulesCustom = true; const r = cs.perfRules[+t.dataset.i]; r.cats = r.cats || []; const v = t.dataset.v; r.cats = r.cats.includes(v) ? r.cats.filter(x => x !== v) : [...r.cats, v]; redraw(); },
    ruleadd: () => { readForm(); cs.perfRulesCustom = true; cs.perfRules = cs.perfRules || []; cs.perfRules.push({ reason: '', keywords: '', cats: [] }); ruleOpen.add(cs.perfRules.length - 1); redraw(); },
    ruledel: t => { readForm(); cs.perfRulesCustom = true; const i = +t.dataset.i; if (!confirm(`'${cs.perfRules[i].reason || '이 규칙'}'을 지울까요?`)) return; cs.perfRules.splice(i, 1); ruleOpen.clear(); ruleCat.clear(); redraw(); },
    bencatopen: t => { const i = +t.dataset.i; readForm(); catOpen.has(i) ? catOpen.delete(i) : catOpen.add(i); redraw(); },
    benadd: () => { readForm(); cs.benefits.push({ name: '', type: 'rate', value: null, cap: null, minPerf: null, cats: [], keywords: '' }); opened.add(cs.benefits.length - 1); redraw(); },
    bendel: t => { readForm(); const i = +t.dataset.i; if (!confirm(`'${cs.benefits[i].name || '이 혜택'}'을 지울까요?`)) return; cs.benefits.splice(i, 1); opened.clear(); catOpen.clear(); redraw(); },
    cardexcat: t => { readForm(); const v = t.dataset.v; cs.exCats = cs.exCats || []; cs.exCats = cs.exCats.includes(v) ? cs.exCats.filter(x => x !== v) : [...cs.exCats, v]; optOpen = true; redraw(); },
    presetpick: () => {
      readForm();
      const list = [...CARD_PRESETS].sort((x, y) => (x === sugg ? -1 : y === sugg ? 1 : 0));
      const pel = openSheet('혜택 불러오기', () => `<div class="muted" style="margin:0 4px 8px">고르면 지금 혜택 목록이 바뀌어요. 저장해야 반영돼요.</div>${list.map(p => `<div class="card" style="cursor:pointer" data-act="presetuse" data-p="${p.id}"><b>${esc(p.name)}</b>${p === sugg ? ' <span class="tag">추천</span>' : ''}<div class="muted" style="margin-top:4px">${esc(p.note || '')}</div><div class="muted" style="margin-top:4px">${p.benefits.map(b => esc(b.name)).join(' · ')}</div></div>`).join('')}
        <div class="muted" style="margin:8px 4px">목록에 없는 카드는 이름을 알려주시면 추가할 수 있어요.</div>`);
      pel._local = { presetuse: t => {
        const p = CARD_PRESETS.find(x => x.id === t.dataset.p);
        if (cs.benefits.length && !confirm(`지금 혜택 ${cs.benefits.length}개를 지우고 '${p.name}'으로 바꿀까요?`)) return;
        Object.assign(cs, applyPreset(cs, p));
        closeSheet();
        opened.clear(); catOpen.clear();
        el.querySelector('.sheetbody').innerHTML = draw();
      } };
    },
    bakrestore: () => {
      readForm();
      const b = jclone(S.cardBak[id].card);
      for (const k of ['perfStartDay', 'payDay', 'billStartDay', 'payAccount']) if (cs[k] != null) delete b[k]; // 결제일 등 지금 값은 유지
      Object.assign(cs, b);
      opened.clear(); catOpen.clear();
      el.querySelector('.sheetbody').innerHTML = draw(); // redraw는 화면의 옛 값을 다시 읽어서 안 씀
      toast('되살렸어요. 저장을 눌러주세요');
    },
    bencat: t => { readForm(); const b = cs.benefits[+t.dataset.i]; b.cats = b.cats || []; const v = t.dataset.v; b.cats = b.cats.includes(v) ? b.cats.filter(x => x !== v) : [...b.cats, v]; redraw(); },
    cardsave: async () => {
      readForm();
      const asset = S.cfg.assets.find(x => x.id === id);
      asset.card = cs;
      closeSheet();
      await saveCfg();
      rebuild(); render();
      toast('저장했어요');
    },
  };
}

function openCardDiscount(id) {
  const a = S.amap.get(id);
  const i = cardInfo(a);
  openEntry(null, { k: 'e', a: id, c: S.cfg.categories.expense.includes('오차수정') ? '오차수정' : '', m: '카드할인', amt: -i.benPrev.total, note: `지난 기간(${fmtP(i.prev)}) 예상 할인 ${won(i.benPrev.total)}원이에요. 실제 할인 금액과 다르면 고쳐서 저장하세요.` });
}
function openCardPayOne(id) {
  const a = S.amap.get(id);
  const b = C.cardBills(S.all, a);
  const amt = b && b.pending ? b.pending.amt : Math.max(0, -(S.bal.get(id) || 0));
  const note = b && b.pending ? `${periodLabel(b.pending.period)} ${won(b.pending.amt)}원이에요. 실제 청구 금액과 다르면 고쳐서 저장하세요.` : '';
  openEntry(null, { k: 't', a: (a.card && a.card.payAccount) || C.lastPayAccount(S.all, id) || '', to: id, m: '카드정산 결제', amt, note });
}
// 결제 계좌·결제일이 같은 카드는 한꺼번에 결제
function openCardPay(id) {
  const me = S.amap.get(id);
  const accOf = c => (c.card && c.card.payAccount) || C.lastPayAccount(S.all, c.id) || '';
  const dayOf = c => Number((c.card || {}).payDay) || C.inferPayDay(S.all, c.id) || 0;
  const acc0 = accOf(me), day0 = dayOf(me);
  const group = acc0 ? activeAssets().filter(c => c.type === 'credit' && accOf(c) === acc0 && dayOf(c) === day0) : [me];
  if (group.length <= 1) return openCardPayOne(id);
  group.sort((x, y) => (x.id === id ? -1 : y.id === id ? 1 : 0));
  const rows = group.map(c => {
    const b = C.cardBills(S.all, c);
    const p = b && b.pending;
    return { id: c.id, name: c.name, label: p ? `${periodLabel(p.period)}` : '결제할 금액 없음', amt: p ? p.amt : 0, on: !!(p && p.amt > 0), payDate: p ? p.payDate : null };
  });
  let acc = acc0;
  const today = C.todayStr();
  const pd = (rows.find(r => r.id === id && r.payDate) || rows.find(r => r.payDate) || {}).payDate;
  let date = pd && pd <= today ? pd : today;
  const banks = activeAssets().filter(x => ['bank', 'cash', 'pay'].includes(x.type));
  const total = () => rows.filter(r => r.on).reduce((s, r) => s + (Number(r.amt) || 0), 0);
  const draw = () => `<div class="card">
      <div class="muted" style="font-size:13px;margin-bottom:6px">결제 계좌·결제일(${day0 ? day0 + '일' : '-'})이 같은 카드예요. 빼고 싶은 카드는 체크를 끄고, 청구서와 다르면 금액을 고쳐주세요.</div>
      ${rows.map((r, i) => `<div class="catrow"><div class="row" style="gap:10px;align-items:center">
        <button class="cbox ${r.on ? 'on' : ''}" data-act="cp_tog" data-i="${i}" style="flex:none">${r.on ? '✓' : ''}</button>
        <div class="grow" style="min-width:0"><div>${esc(r.name)}</div><div class="muted" style="font-size:12px">${esc(r.label)}</div></div>
        <input class="cp_amt num" data-i="${i}" inputmode="numeric" value="${r.amt ? won(r.amt) : ''}" placeholder="0" style="width:120px;text-align:right"></div></div>`).join('')}
      <div class="row between" style="margin-top:10px"><b>합계</b><b class="num" id="cp_total">${won(total())}원</b></div>
    </div>
    <div class="card"><div class="grid2">
      <div class="field"><label>출금 계좌</label><select id="cp_acc">${banks.map(x => `<option value="${x.id}" ${x.id === acc ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></div>
      <div class="field"><label>결제일</label><input id="cp_date" type="date" value="${date}"></div>
    </div></div>
    <button class="btn block" data-act="cp_go">한꺼번에 결제 저장</button>
    <div style="text-align:center;margin-top:10px"><button class="link" data-act="cp_one">${esc(me.name)}만 따로 입력</button></div>`;
  const el = openSheet('카드 한꺼번에 결제', draw);
  const upd = () => { const t = el.querySelector('#cp_total'); if (t) t.textContent = `${won(total())}원`; };
  el.addEventListener('input', e => {
    const t = e.target;
    if (t.classList.contains('cp_amt')) { const v = C.evalAmount(t.value); rows[+t.dataset.i].amt = Number.isFinite(v) ? v : 0; upd(); }
  });
  el.addEventListener('change', e => { if (e.target.id === 'cp_acc') acc = e.target.value; if (e.target.id === 'cp_date') date = e.target.value; });
  el._local = {
    cp_tog: t => { const r = rows[+t.dataset.i]; r.on = !r.on; el.querySelector('.sheetbody').innerHTML = draw(); },
    cp_one: () => { closeSheet(); setTimeout(() => openCardPayOne(id), 150); },
    cp_go: async () => {
      const pick = rows.filter(r => r.on && Number(r.amt) > 0);
      if (!pick.length) { toast('결제할 카드를 골라주세요'); return; }
      if (!acc) { toast('출금 계좌를 골라주세요'); return; }
      const tm = C.nowTime();
      const recs = pick.map(r => ({ id: rid(), t: `${date} ${tm}`, k: 't', a: acc, to: r.id, amt: Number(r.amt), m: '카드정산 결제', src: 'app' }));
      closeSheet();
      await addRecords(recs);
    },
  };
}

// ---------------- 더보기 / 예산 설정 ----------------
function viewMore() {
  const total = S.all.length;
  const first = S.all.length ? S.all[S.all.length - 1].t.slice(0, 10) : '-';
  const st = S.cfg.startTab || 'list';
  return `<div class="top"><h1>더보기</h1></div>
  <div class="wrap">
    <div class="card">${budgetSummary(C.todayStr().slice(0, 7))}</div>
    <div class="card menu">
      <button class="mi" data-act="budget"><span class="ic">🎯</span>예산 설정<span class="arrow">›</span></button>
      <button class="mi" data-act="catmgr"><span class="ic">🏷️</span>분류 관리<span class="arrow">›</span></button>
      <button class="mi" data-act="assetmgr"><span class="ic">🏦</span>자산 관리<span class="arrow">›</span></button>
      <button class="mi" data-act="favmgr"><span class="ic">⭐</span>자주 쓰는 내역<span class="arrow">›</span></button>
      <button class="mi" data-act="replace"><span class="ic">🔁</span>내용 찾아 바꾸기<span class="arrow">›</span></button>
      <button class="mi" data-act="cardimp"><span class="ic">🧾</span>카드 이용내역 캡처로 넣기<span class="arrow">›</span></button>
      <button class="mi" data-act="import"><span class="ic">📥</span>가져오기<span class="arrow">›</span></button>
      <button class="mi" data-act="export"><span class="ic">📤</span>내보내기 / 백업<span class="arrow">›</span></button>
    </div>
    <div class="card">
      <div class="row between" style="margin-bottom:10px"><span>자산 탭 계좌 금액</span>
        <div class="seg"><button class="${(S.cfg.assetMode || 'month') === 'month' ? 'on' : ''}" data-act="assetmode" data-v="month">그 달 기준</button><button class="${S.cfg.assetMode === 'cum' ? 'on' : ''}" data-act="assetmode" data-v="cum">누적 잔액</button></div></div>
      <div class="row between"><span>앱을 열면 처음 보이는 화면</span>
        <select id="starttab" style="width:auto">${TABS.filter(t => t[0] !== 'more').map(([k, , n]) => `<option value="${k}" ${st === k ? 'selected' : ''}>${n}</option>`).join('')}</select></div>
      <div class="row between" style="margin-top:10px"><span>내역에 시간 보이기</span>
        <select id="showtime" style="width:auto"><option value="">숨김</option><option value="1" ${S.cfg.showTime ? 'selected' : ''}>보임</option></select></div>
    </div>
    <div class="card">
      <div class="muted">${esc(S.user.email || '')}</div>
      <div class="muted">기록 ${total.toLocaleString()}건 · ${first} 부터</div>
      <div class="muted">앱 버전 ${APP_VER} (${APP_DATE})${S.stale ? ` · <b class="exp">새 버전 ${S.metaVer} 있음</b>` : ''}</div>
      ${S.cfg.lastWrite ? `<div class="muted">마지막 설정 저장: 버전 ${S.cfg.lastWrite.ver} · ${esc(S.cfg.lastWrite.dev || '')} · ${new Date(S.cfg.lastWrite.at).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</div>` : ''}
      <button class="btn sm sub" data-act="logout" style="margin-top:10px">로그아웃</button>
    </div>
  </div>`;
}

function openBudget() {
  const el = openSheet('예산 설정', () => {
    const items = S.cfg.budgets || [];
    const sumItems = items.reduce((s, b) => s + b.amount, 0);
    return `<div class="card">
        <div class="field"><label>전체 예산 (월)</label><input id="btotal" class="num" inputmode="decimal" value="${S.cfg.budgetTotal || ''}" placeholder="비우면 항목 합계 ${won(sumItems)}원"></div>
        <div class="muted" style="margin-bottom:10px">전체 예산은 아래 항목에 넣은 분류들의 지출 합계와 비교해요.</div>
        <button class="btn sm" data-act="btotalsave">전체 예산 저장</button>
      </div>
      <div class="card">${items.map(b => `<div class="catrow row"><div class="grow"><div>${esc(b.name)}</div><div class="muted">${b.cats.map(esc).join(', ')}</div></div><span class="num">${won(b.amount)}</span><button class="iconbtn" data-act="budedit" data-id="${b.id}">✎</button></div>`).join('') || '<div class="empty" style="padding:16px 0">아직 항목이 없어요</div>'}</div>
      <button class="btn block" data-act="budedit">+ 예산 항목 추가</button>`;
  });
  el._refresh = el._draw;
  el._local = {
    btotalsave: async () => {
      const v = C.evalAmount(el.querySelector('#btotal').value);
      S.cfg.budgetTotal = Number.isFinite(v) && v > 0 ? v : null;
      await saveCfg(); render(); toast('저장했어요');
    },
  };
}

function openBudgetEdit(id) {
  const b = id ? JSON.parse(JSON.stringify(S.cfg.budgets.find(x => x.id === id))) : { id: rid(6), name: '', cats: [], amount: 0 };
  const el = openSheet(id ? '예산 항목 수정' : '예산 항목 추가', () => `
    <div class="card">
      <div class="field"><label>분류 (여러 개 고르면 묶어서 계산)</label><div class="chips">${S.cfg.categories.expense.map(c => `<button class="chip ${b.cats.includes(c) ? 'on' : ''}" data-act="budcat" data-v="${esc(c)}">${esc(c)}</button>`).join('')}</div></div>
      <div class="field"><label>이름 (비우면 분류 이름)</label><input id="bn" value="${esc(b.name)}" placeholder="예: 생활비"></div>
      <div class="field"><label>월 예산 (원)</label><input id="ba" class="num" inputmode="decimal" value="${b.amount || ''}"></div>
      <button class="btn block" data-act="budsave">저장</button>
      ${id ? '<button class="btn danger block" data-act="buddel" style="margin-top:8px">삭제</button>' : ''}
    </div>`);
  const read = () => { b.name = el.querySelector('#bn').value.trim(); b.amount = C.evalAmount(el.querySelector('#ba').value) || 0; };
  el._local = {
    budcat: t => { read(); const v = t.dataset.v; b.cats = b.cats.includes(v) ? b.cats.filter(x => x !== v) : [...b.cats, v]; t.classList.toggle('on'); },
    budsave: async () => {
      read();
      if (!b.name && b.cats.length) b.name = b.cats.join('+');
      if (!b.amount || !b.cats.length) { toast('분류와 금액을 넣어주세요'); return; }
      const list = S.cfg.budgets || [];
      const i = list.findIndex(x => x.id === b.id);
      if (i >= 0) list[i] = b; else list.push(b);
      S.cfg.budgets = list;
      closeSheet(); await saveCfg(); render(); toast('저장했어요');
    },
    buddel: async () => {
      if (!confirm('이 예산 항목을 삭제할까요?')) return;
      S.cfg.budgets = S.cfg.budgets.filter(x => x.id !== b.id);
      closeSheet(); await saveCfg(); render();
    },
  };
}

// ---------------- 빠른 입력 / 붙여넣기 ----------------
function matchCardAsset(p) {
  if (!p.card) return null;
  const kw = /KB/i.test(p.card) ? '국민' : /BC|비씨/i.test(p.card) ? '비씨' : /NH|농협/i.test(p.card) ? '농협' : p.card;
  const cands = activeAssets().filter(a => (a.type === 'credit' || a.type === 'check') && a.name.includes(kw));
  if (!cands.length) return null;
  if (cands.length === 1) return cands[0].id;
  const txt = p.raw || '';
  const pick = cands.find(a => (/ZERO|제로/i.test(txt) && a.name.includes('제로')) || (/네이버/.test(txt) && a.name.includes('네이버')) || (/K-?패스/i.test(txt) && a.name.includes('K패스')));
  if (pick) return pick.id;
  const last = S.all.find(r => cands.some(a => a.id === r.a));
  return last ? last.a : cands[0].id;
}
function presetFromMemo(m, amt, extra = {}) {
  const hit = m ? S.memoIdx.get(m) || (() => { for (const [k, v] of S.memoIdx) if (k.startsWith(m) || m.startsWith(k)) return v; return null; })() : null;
  const p = { k: 'e', m: m || '', amt: amt ?? '' };
  if (hit && hit.k !== 't' && hit.k !== 'adj') { p.k = hit.k; p.c = hit.c; if (!extra.a) p.a = hit.a; }
  return Object.assign(p, extra);
}
function quickSubmit(text) {
  const q = C.parseQuickText(text);
  if (!q) return;
  openEntry(null, presetFromMemo(q.m, q.amt));
}
async function quickPaste() {
  let text = '';
  try { text = await navigator.clipboard.readText(); } catch { text = ''; }
  if (text && text.trim()) return pasteParse(text);
  const el = openSheet('붙여넣기 입력', () => `
    <div class="card"><div class="muted" style="margin-bottom:8px">카드 승인 문자나 알림 내용을 붙여넣으세요.</div>
      <textarea id="ptext" rows="6" placeholder="삼성카드승인 12,300원 12/18 14:05 스타벅스"></textarea>
      <button class="btn block" data-act="pgo" style="margin-top:10px">읽기</button></div>`, el => setTimeout(() => el.querySelector('#ptext').focus(), 50));
  el._local = { pgo: () => { const v = el.querySelector('#ptext').value; closeSheet(); pasteParse(v); } };
}
function pasteParse(text) {
  const rows = C.parseCardList(text);
  if (rows.length >= 2 || (rows.length === 1 && rows[0].card)) return openCardImport(text);
  const p = C.parseNotification(text);
  if (!p || p.amt == null) { const q = C.parseQuickText(text); if (q && q.amt != null) return openEntry(null, presetFromMemo(q.m, q.amt)); toast('금액을 못 찾았어요'); return; }
  p.raw = text;
  const a = matchCardAsset(p);
  const pre = presetFromMemo(p.m, p.amt, a ? { a } : {});
  pre.t = p.t;
  pre.note = `붙여넣은 내용에서 읽었어요${p.cancel ? ' (취소 → 마이너스로 입력)' : ''}. 맞는지 확인하고 저장하세요.`;
  openEntry(null, pre);
}
// ---------------- 카드 이용내역 캡처로 넣기 ----------------
const cardKey = s => String(s || '').toLowerCase().replace(/\.{2,}|…/g, '').replace(/\s+/g, '');
function cardAssetFor(label) {
  const map = S.cfg.cardMap || {};
  const key = cardKey(label);
  if (!key) return map[''] || null;
  let best = null, bl = 0;
  for (const [k, v] of Object.entries(map)) {
    if (!k || !S.amap.get(v)) continue;
    if ((key.startsWith(k) || k.startsWith(key)) && k.length > bl) { best = v; bl = k.length; }
  }
  if (best) return best;
  // 글자 인식이 조금 틀려도: 앞부분이 8글자 이상 같은 카드 (zeroedition2(xe… ↔ zeroedition2(포…)
  const lcp = (x, y) => { let i = 0; while (i < x.length && i < y.length && x[i] === y[i]) i++; return i; };
  const near = Object.entries(map).filter(([k, v]) => k && S.amap.get(v)).map(([k, v]) => [lcp(k, key), v]).filter(([n]) => n >= 8).sort((x, y) => y[0] - x[0]);
  if (near.length && (near.length === 1 || near[0][0] > near[1][0] || near[0][1] === near[1][1])) return near[0][1];
  // 자산 이름으로 추측 (ZERO→제로, 이름 조각이 모두 들어 있으면)
  const norm = key.replace(/zero/g, '제로');
  const cands = activeAssets().filter(a => ['credit', 'check'].includes(a.type));
  const hit = cands.filter(a => { const parts = a.name.toLowerCase().split(/[_\s]+/).filter(Boolean); return parts.length && parts.every(p => norm.includes(p)); });
  return hit.length === 1 ? hit[0].id : null;
}
const CI_RULES = [
  [/택시|카카오t|우버|타다/i, '교통/차량', '택시비'],
  [/후불교통|버스|지하철|코레일|ktx|srt/i, '교통/차량', null],
  [/씨유|\bcu\b|\(cu\)|gs25|지에스25|세븐일레븐|이마트24|미니스톱/i, '마트/편의점', null],
  [/스타벅스|투썸|폴바셋|폴 바셋|매머드|메가커피|메가mgc|컴포즈|이디야|빽다방|할리스|커피|카페/i, '카페', null],
  [/버거킹|맥도날드|롯데리아|맘스터치|kfc|서브웨이/i, '식비', null],
  [/메가박스|cgv|롯데시네마/i, '문화생활', null],
  [/안과|치과|의원|병원|약국|한의원|피부과|정형외과|내과/i, '의료', null],
];
function merchantCore(m) { return String(m || '').replace(/\(주\)|주식회사|㈜/g, '').replace(/\(.*?\)/g, '').split(/[\s\-_]+/).filter(Boolean)[0] || ''; }
function guessForMerchant(m) {
  const mm = S.cfg.merchantMap || {};
  const key = cardKey(m);
  if (mm[key]) return { ...mm[key], learned: true };
  const cats = S.cfg.categories.expense;
  for (const [re, c, memo] of CI_RULES) if (re.test(m) && cats.includes(c)) return { c, m: memo || m };
  const core = merchantCore(m);
  // 결제 대행 이름(네이버페이 등)은 무엇을 샀는지 알 수 없어서 예전 기록으로 추측하지 않음
  if (core.length >= 2 && !/^(네이버페이|카카오페이|토스|토스페이|페이코|삼성페이|애플페이|인터넷상거래|kg이니시스|nhn|다날|쿠페이|ssgpay|스마일페이|naverpay)$/i.test(core)) {
    const hit = (S.memoStats || []).find(o => o.k === 'e' && o.m.includes(core) && cats.includes(o.c));
    if (hit) return { c: hit.c, m: hit.m };
  }
  return { c: '', m };
}
// ---------- 캡처 이미지 글자 인식 (폰·PC 안에서 처리, 이미지는 밖으로 안 나감) ----------
const OCR_JS = 'https://cdn.jsdelivr.net/npm/tesseract.js@7.0.0/dist/tesseract.min.js';
let ocrWorkerP = null;
function loadScript(src) {
  return new Promise((ok, no) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => no(new Error('글자 인식 프로그램을 못 받았어요')); document.head.appendChild(s); });
}
function ocrWorker() {
  if (!ocrWorkerP) {
    ocrWorkerP = (async () => {
      if (!window.Tesseract) await loadScript(OCR_JS);
      return window.Tesseract.createWorker('kor+eng', 1, { logger: m => S._ocrLog && S._ocrLog(m) });
    })().catch(e => { ocrWorkerP = null; throw e; });
  }
  return ocrWorkerP;
}
async function ocrCanvas(file) {
  let img;
  try { img = await createImageBitmap(file); } catch (e) {
    img = await new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = URL.createObjectURL(file); });
  }
  const w0 = img.width, h0 = img.height;
  const sc = w0 < 900 ? 1200 / w0 : w0 > 2000 ? 1600 / w0 : 1; // 폰 캡처 원래 크기가 가장 잘 읽힘
  const cv = document.createElement('canvas');
  cv.width = Math.round(w0 * sc); cv.height = Math.round(h0 * sc);
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, cv.width, cv.height);
  const d = ctx.getImageData(0, 0, cv.width, cv.height), px = d.data;
  let sum = 0;
  for (let i = 0; i < px.length; i += 4) { const g = px[i] * 0.299 + px[i + 1] * 0.587 + px[i + 2] * 0.114; px[i] = px[i + 1] = px[i + 2] = g; sum += g; }
  if (sum / (px.length / 4) < 110) for (let i = 0; i < px.length; i += 4) { px[i] = px[i + 1] = px[i + 2] = 255 - px[i]; } // 어두운 화면이면 뒤집기
  ctx.putImageData(d, 0, 0);
  return cv;
}
async function ocrImages(files, onStep) {
  const w = await ocrWorker();
  const out = [];
  for (let i = 0; i < files.length; i++) {
    onStep(i, files.length);
    const cv = await ocrCanvas(files[i]);
    const { data } = await w.recognize(cv);
    out.push(C.normalizeOcrText(data.text));
  }
  return out.join('\n=====\n');
}
document.addEventListener('paste', e => { if (S._ciPaste) S._ciPaste(e); });

function openCardImport(text) {
  let rows = [];
  let raw = text || '';
  let defA = (S.cfg.cardMap || {})[''] || null;
  let busy = false, busyMsg = '', fromImg = false;
  const isPC = !/iPhone|iPad|Android/.test(navigator.userAgent);
  const markDup = () => {
    for (const r of rows) {
      const a = r.a || (r.card ? null : defA);
      const same = S.all.filter(x => x.k === 'e' && x.t.slice(0, 10) === r.date && x.amt === r.amt);
      r.dup = same.some(x => !a || x.a === a) ? 'same' : same.length ? 'maybe' : '';
      if (r.dup === 'same' && !r._touched) r.on = false;
    }
  };
  let nameCands = null;
  const knownNames = () => {
    if (nameCands) return nameCands;
    const seen = new Set(), xs = [], ms = [];
    for (const r of S.all) {
      if (r.k !== 'e') continue;
      if (r.x && !seen.has(r.x)) { seen.add(r.x); xs.push(r.x); } // 카드 앱에 찍힌 이름 (예전 캡처로 넣은 것)
      if (r.m && !seen.has(r.m)) { seen.add(r.m); ms.push(r.m); }
      if (xs.length + ms.length > 8000) break;
    }
    return (nameCands = [...xs, ...ms]);
  };
  const build = () => {
    rows = C.parseCardList(raw).map(p => {
      if (fromImg) { const f = C.fixOcrName(p.merchant, knownNames()); if (f !== p.merchant) { p.ocrName = p.merchant; p.merchant = f; } }
      const g = guessForMerchant(p.merchant);
      return { ...p, a: p.card ? cardAssetFor(p.card) : null, c: g.c || '', m: g.m || p.merchant, on: !p.cancel };
    });
    markDup();
  };
  if (raw) build();
  const assetOpts = sel => `<option value="">카드 고르기</option>` + activeAssets().filter(a => ['credit', 'check', 'pay', 'cash', 'bank'].includes(a.type)).map(a => `<option value="${a.id}" ${sel === a.id ? 'selected' : ''}>${esc(a.name)}</option>`).join('');
  const catOpts = sel => `<option value="">분류</option>` + S.cfg.categories.expense.map(c => `<option ${sel === c ? 'selected' : ''}>${esc(c)}</option>`).join('');
  const draw = () => {
    if (!rows.length) {
      if (busy) return `<div class="card" style="text-align:center;padding:28px 16px"><div style="font-size:28px">🔎</div><b style="display:block;margin-top:8px">캡처에서 글자 읽는 중…</b><div class="muted" id="ci_prog" style="margin-top:6px">${esc(busyMsg)}</div><div class="muted" style="font-size:12px;margin-top:10px">처음 한 번은 한국어 인식 파일을 받느라 조금 더 걸려요.</div></div>`;
      return `<div class="card"><b>캡처 이미지로 넣기</b><div class="muted" style="margin:4px 0 10px">카드사 앱 이용내역 캡처를 고르세요. 여러 장도 돼요.${isPC ? ' PC에서는 캡처 후 이 화면에서 Ctrl+V로 붙여넣거나 파일을 끌어다 놓아도 돼요.' : ''}</div>
        <label class="btn block" style="display:block;text-align:center;cursor:pointer">📷 캡처 고르기<input type="file" id="ci_img" accept="image/*" multiple style="display:none"></label>
        <div class="muted" style="font-size:12px;margin-top:8px">이미지는 이 기기 안에서만 읽고 어디에도 올리지 않아요.</div></div>
      <div class="card"><div class="muted" style="margin-bottom:8px">${raw && fromImg ? '읽은 글자예요. 결제가 안 잡혔으면 고쳐서 다시 읽어보세요.' : '또는 글자를 붙여넣기 (사진 앱에서 캡처를 열고 텍스트 인식 → 모두 선택 → 복사)'}</div>
        <textarea id="ci_text" rows="8" placeholder="카드이용내역&#10;12월 20일 일요일&#10;이마트24 강서금란점&#10;2,500 원&#10;26.12.20 19:49 | 일시불">${esc(raw)}</textarea>
        <div class="row" style="gap:8px;margin-top:10px"><button class="btn sub" data-act="ci_clip">클립보드에서 붙여넣기</button><button class="btn grow" data-act="ci_read">읽기</button></div>
        ${raw ? '<div class="muted" style="margin-top:8px">읽은 결제가 없어요. 글자가 제대로 복사됐는지 확인해 주세요.</div>' : ''}</div>`;
    }
    const noCard = rows.some(r => !r.card);
    const n = rows.filter(r => r.on).length;
    return `<div class="card"><div class="row between"><b>${rows.length}건 읽었어요</b><button class="link" data-act="ci_again">다시 붙여넣기</button></div>
      ${noCard ? `<div class="field" style="margin-top:8px"><label>카드 이름이 없는 줄의 카드</label><select id="ci_def">${assetOpts(defA)}</select></div>` : ''}
      <div class="muted" style="font-size:12px;margin-top:6px">이미 가계부에 있는 결제와 거래취소는 체크를 빼뒀어요. 분류·내용은 예전 기록을 보고 채웠어요.</div>
      ${fromImg ? '<div class="muted" style="font-size:12px;margin-top:6px;color:var(--warn)">이미지에서 읽은 거라 가게 이름이 틀릴 수 있어요. 금액·날짜를 한 번 확인해 주세요.</div>' : ''}</div>
      <div class="card">${rows.map((r, i) => `<div class="catrow" style="${r.on ? '' : 'opacity:.55'}">
        <div class="row" style="gap:10px;align-items:flex-start">
          <button class="cbox ${r.on ? 'on' : ''}" data-act="ci_tog" data-i="${i}" style="flex:none;margin-top:2px">${r.on ? '✓' : ''}</button>
          <div class="grow" style="min-width:0">
            <div class="row between"><span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(r.merchant)}</span><b class="num" style="flex:none;margin-left:8px">${won(r.amt)}</b></div>
            <div class="muted" style="font-size:12px">${r.date.slice(5).replace('-', '/')}${r.time ? ' ' + r.time : ''}${r.card ? ' · ' + esc(r.card) : ''}${r.foreign ? ' · ' + esc(r.foreign) : ''}${r.cancel ? ' · <span class="exp">거래취소</span>' : ''}${r.dup === 'same' ? ' · <span class="exp">이미 있음</span>' : r.dup === 'maybe' ? ' · 같은 날 같은 금액 있음' : ''}</div>
            ${r.ocrName ? `<div class="muted" style="font-size:12px">읽은 글자 '${esc(r.ocrName)}' → 예전 기록 이름으로 바꿨어요</div>` : ''}
            <input class="ci_m" data-i="${i}" value="${esc(r.m)}" placeholder="내용" style="margin-top:6px">
            <div class="grid2" style="margin-top:6px"><select class="ci_c" data-i="${i}">${catOpts(r.c)}</select><select class="ci_a" data-i="${i}">${assetOpts(r.a || (r.card ? '' : defA))}</select></div>
          </div></div></div>`).join('')}</div>
      <button class="btn block" data-act="ci_save" ${n ? '' : 'disabled'}>선택한 ${n}건 저장</button>
      <div style="height:20px"></div>`;
  };
  const el = openSheet('카드 이용내역 넣기', draw, null, { full: true });
  const redraw = () => { const b = el.querySelector('.sheetbody'); const st = b.scrollTop; b.innerHTML = draw(); b.scrollTop = st; };
  el.addEventListener('input', e => { const t = e.target; if (t.classList.contains('ci_m')) { rows[+t.dataset.i].m = t.value; rows[+t.dataset.i]._touched = true; } if (t.id === 'ci_text') raw = t.value; });
  el.addEventListener('change', e => {
    const t = e.target;
    if (t.classList.contains('ci_c')) { rows[+t.dataset.i].c = t.value; rows[+t.dataset.i]._touched = true; }
    if (t.classList.contains('ci_a')) { rows[+t.dataset.i].a = t.value || null; markDup(); redraw(); }
    if (t.id === 'ci_def') { defA = t.value || null; markDup(); redraw(); }
  });
  const runOcr = async files => {
    files = [...files].filter(f => f && /^image\//.test(f.type));
    if (!files.length) return;
    busy = true; busyMsg = '준비 중'; rows = []; redraw();
    S._ocrLog = m => {
      const p = el.querySelector('#ci_prog'); if (!p) return;
      if (/loading|initializ/i.test(m.status)) p.textContent = `인식 파일 받는 중${m.progress ? ' ' + Math.round(m.progress * 100) + '%' : ''}`;
      else if (/recogniz/i.test(m.status)) p.textContent = `${busyMsg} · ${Math.round((m.progress || 0) * 100)}%`;
    };
    try {
      raw = await ocrImages(files, (i, n) => { busyMsg = n > 1 ? `${i + 1}/${n}장 읽는 중` : '읽는 중'; const p = el.querySelector('#ci_prog'); if (p) p.textContent = busyMsg; });
      fromImg = true;
      build();
    } catch (e) {
      console.error(e); toast(e.message || '글자를 못 읽었어요');
    } finally {
      busy = false; S._ocrLog = null;
      if (el.isConnected) redraw();
    }
  };
  el.addEventListener('change', e => { if (e.target.id === 'ci_img') { runOcr(e.target.files); e.target.value = ''; } });
  S._ciPaste = e => {
    if (!el.isConnected) { S._ciPaste = null; return; }
    if (rows.length || busy) return;
    const files = [...(e.clipboardData && e.clipboardData.files || [])].filter(f => /^image\//.test(f.type));
    if (files.length) { e.preventDefault(); runOcr(files); }
  };
  el.addEventListener('dragover', e => { if (!rows.length) e.preventDefault(); });
  el.addEventListener('drop', e => { if (rows.length || busy) return; e.preventDefault(); runOcr(e.dataTransfer.files); });
  el._local = {
    ci_read: () => { const ta = el.querySelector('#ci_text'); if (ta) raw = ta.value; build(); redraw(); },
    ci_clip: async () => { try { raw = await navigator.clipboard.readText(); } catch { toast('클립보드를 못 읽었어요. 직접 붙여넣어 주세요'); return; } build(); redraw(); },
    ci_again: () => { rows = []; raw = ''; fromImg = false; redraw(); },
    ci_tog: t => { const r = rows[+t.dataset.i]; r.on = !r.on; r._touched = true; redraw(); },
    ci_save: async () => {
      const pick = rows.filter(r => r.on);
      const miss = pick.filter(r => !(r.a || (!r.card && defA)));
      if (miss.length) { toast(`카드를 골라주세요 (${miss.length}건)`); return; }
      const recs = pick.map(r => {
        const rec = { id: rid(), t: `${r.date} ${r.time || '12:00'}`, k: 'e', amt: r.amt, a: r.a || defA, m: (r.m || r.merchant).trim(), src: 'card' };
        if (r.c) rec.c = r.c;
        if (rec.m !== r.merchant) rec.x = r.merchant;
        return rec;
      });
      // 배우기: 카드 이름 → 자산, 가맹점 → 분류·내용
      const cm = { ...(S.cfg.cardMap || {}) }, mm = { ...(S.cfg.merchantMap || {}) };
      for (const r of pick) {
        const a = r.a || defA;
        if (r.card && a) cm[cardKey(r.card)] = a;
        if (r.c || (r.m && r.m.trim() !== r.merchant)) mm[cardKey(r.merchant)] = { c: r.c || '', m: (r.m || r.merchant).trim() };
      }
      if (defA) cm[''] = defA;
      S.cfg.cardMap = cm; S.cfg.merchantMap = mm;
      closeSheet();
      await addRecords(recs);
      saveCfg().catch(console.error);
    },
  };
}

function openFavPick() {
  const favs = S.cfg.favorites || [];
  if (!favs.length) { toast('입력 화면에서 ⭐ 를 눌러 자주 쓰는 내역을 추가하세요'); return; }
  const el = openSheet('자주 쓰는 내역', () => `<div class="card">${favs.map((x, i) => `<div class="catrow row" data-act="favuse" data-i="${i}"><div class="grow"><div>${esc(x.m || x.c || '')}</div><div class="muted">${C.KIND[x.k]} · ${esc(x.c || '')} · ${esc(assetName(x.a))}</div></div><span class="num">${x.amt ? won(x.amt) : ''}</span></div>`).join('')}</div>`);
  el._local = { favuse: t => { const x = favs[+t.dataset.i]; closeSheet(); openEntry(null, { k: x.k, c: x.c || '', a: x.a || undefined, to: x.to || '', m: x.m || '', amt: x.amt ?? '', tags: x.tags }); } };
}

// ---------------- 필터 ----------------
function openFilter() {
  const f = { a: [...S.filter.a], c: [...S.filter.c], k: [...S.filter.k] };
  const [from, to] = S.listMode === 'month' ? [`${S.ym.slice(0, 4)}-01-01`, `${S.ym.slice(0, 4)}-12-31`] : monthRange(S.ym);
  const per = new Map();
  for (const r of S.all) {
    if (!inRange(r, from, to)) continue;
    const add = (id, k, v) => { const o = per.get(id) || { i: 0, e: 0, ti: 0, to: 0 }; o[k] += v; per.set(id, o); };
    if (r.k === 'e') add(r.a, 'e', r.amt);
    else if (r.k === 'i') add(r.a, 'i', r.amt);
    else if (r.k === 't') { add(r.a, 'to', r.amt); if (r.to) add(r.to, 'ti', r.amt); }
  }
  let tab = 'a';
  const el = openSheet('필터', () => {
    const box = (on, act, v, label, right = '') => `<div class="item" data-act="${act}" data-v="${esc(v)}"><span class="cbox ${on ? 'on' : ''}">${on ? '✓' : ''}</span><div class="grow">${label}</div>${right}</div>`;
    let list = '';
    if (tab === 'a') {
      list = `<div class="item muted" style="font-size:12px"><span class="grow"></span><span style="min-width:96px;text-align:right">수입 / 이체입금</span><span style="min-width:96px;text-align:right">지출 / 이체출금</span></div>` +
        sortedAssets().filter(a => !a.closed || per.has(a.id)).map(a => { const o = per.get(a.id); return box(f.a.includes(a.id), 'fa', a.id, esc(a.name), o ? `<span class="num" style="min-width:96px;text-align:right;font-size:12px"><span class="inc">${won(o.i)}</span><br><span class="muted">${won(o.ti)}</span></span><span class="num" style="min-width:96px;text-align:right;font-size:12px"><span class="exp">${won(o.e)}</span><br><span class="muted">${won(o.to)}</span></span>` : ''); }).join('');
    } else if (tab === 'c') {
      const cs = [...new Set([...S.cfg.categories.expense, ...S.cfg.categories.income])];
      list = cs.map(c => box(f.c.includes(c), 'fc', c, esc(c))).join('');
    } else {
      list = [['e', '지출'], ['i', '수입'], ['t', '이체'], ['adj', '잔액조정']].map(([k, n]) => box(f.k.includes(k), 'fk', k, n)).join('');
    }
    return `<div class="seg full" style="margin-bottom:10px">${[['a', '자산'], ['c', '분류'], ['k', '구분']].map(([k, n]) => `<button class="${tab === k ? 'on' : ''}" data-act="ftab" data-v="${k}">${n}${f[k].length ? ` (${f[k].length})` : ''}</button>`).join('')}</div>
      <div class="day">${list}</div>
      <div class="grid2"><button class="btn sub" data-act="freset">모두 해제</button><button class="btn" data-act="fapply">적용</button></div>`;
  });
  const redraw = () => { const b = el.querySelector('.sheetbody'); const st = b.scrollTop; b.innerHTML = el._draw(); b.scrollTop = st; };
  const tog = (k, v) => { f[k] = f[k].includes(v) ? f[k].filter(x => x !== v) : [...f[k], v]; redraw(); };
  el._local = {
    ftab: t => { tab = t.dataset.v; redraw(); },
    fa: t => tog('a', t.dataset.v), fc: t => tog('c', t.dataset.v), fk: t => tog('k', t.dataset.v),
    freset: () => { f.a = []; f.c = []; f.k = []; redraw(); },
    fapply: () => { S.filter = f; if (S.listMode === 'sum') S.listMode = 'day'; closeSheet(); render(); },
  };
}

// ---------------- 입력 / 수정 ----------------
const KTITLE = { e: '지출', i: '수입', t: '이체', adj: '잔액조정' };
function openEntry(tx, preset = {}) {
  const editing = !!tx;
  const f = tx ? JSON.parse(JSON.stringify(tx)) : {
    id: rid(), k: preset.k || 'e', amt: preset.amt ?? '', a: preset.a ?? (S.lastAsset || (activeAssets()[0] || {}).id), to: preset.to || '',
    c: preset.c ?? '', m: preset.m || '', tags: preset.tags ? [...preset.tags] : [], x: preset.x || '',
    t: preset.t || `${S.listMode === 'cal' && S.selDay ? S.selDay : C.todayStr()} ${C.nowTime()}`, src: 'app',
  };
  f.amt = f.amt === '' || f.amt == null ? '' : String(f.amt);
  const touched = { c: !!preset.c || editing, a: !!preset.a || editing, ben: !!(tx && tx.ben) };
  const rep = { mode: null, n: 3, cycle: 'month' }; // 반복/할부
  let panel = null; // 'amt' | 'cat' | 'asset' | 'to' | 'date' | 'tag' | 'rep' | null
  let calYm = null; // 달력에서 보고 있는 달
  let showX = !!f.x;
  const isTr = () => f.k === 't';
  const fmtDate = t => { const d = C.parseDate(t); return `${d.getFullYear()}. ${d.getMonth() + 1}. ${d.getDate()}. (${C.DOW[d.getDay()]})${S.cfg.showTime && t.length > 10 ? ' ' + t.slice(11, 16) : ''}`; };
  const amtDisp = () => {
    if (f.amt === '') return '';
    const v = C.evalAmount(f.amt);
    const isExpr = /[+\-*/×÷]/.test(f.amt.replace(/^-/, ''));
    return isExpr ? esc(f.amt.replace(/\*/g, '×').replace(/\//g, '÷')) + (Number.isFinite(v) ? ` <span class="muted">= ${won(v)}</span>` : '') : (Number.isFinite(v) ? won(v) : esc(f.amt));
  };
  const accent = () => (f.k === 'i' ? 'var(--inc)' : f.k === 'e' ? 'var(--exp)' : 'var(--text)');
  const repLabel = () => rep.mode === 'inst' ? `할부 ${rep.n}개월` : rep.mode === 'rep' ? `${rep.cycle === 'week' ? '매주' : '매달'} ${rep.n}회` : '반복/할부';
  const assetGrid = (sel, act) => `<div class="kgrid">${activeAssets().map(a => `<button class="${a.id === sel ? 'on' : ''}" data-act="${act}" data-v="${a.id}">${esc(a.name)}</button>`).join('')}<button data-act="e_addasset" class="muted">추가</button></div>`;
  const panelHtml = () => {
    if (panel === 'amt') {
      const keys = [['+', '-', '×', '÷'], ['7', '8', '9', '='], ['4', '5', '6', '.'], ['1', '2', '3', '⌫'], ['00', '0', '000', '확인']];
      return `<div class="phead"><span>금액</span><button class="iconbtn" data-act="e_close">✕</button></div>
        <div class="keypad">${keys.flat().map(k => `<button class="${k === '확인' ? 'ok' : /[+\-×÷=]/.test(k) ? 'op' : ''}" data-act="e_key" data-v="${k}">${k}</button>`).join('')}</div>`;
    }
    if (panel === 'cat') {
      return `<div class="phead"><span>분류</span><span><button class="iconbtn" data-act="e_catmgr" title="분류 관리">✎</button><button class="iconbtn" data-act="e_close">✕</button></span></div>
        <div class="kgrid">${cats(f.k).map(c => `<button class="${f.c === c ? 'on' : ''}" data-act="e_cat" data-v="${esc(c)}">${esc(c)}</button>`).join('')}<button data-act="e_newcat" class="muted">추가</button></div>`;
    }
    if (panel === 'asset' || panel === 'to') {
      return `<div class="phead"><span>${panel === 'to' ? '입금 자산' : isTr() ? '출금 자산' : '자산'}</span><span><button class="iconbtn" data-act="e_assetmgr" title="자산 관리">✎</button><button class="iconbtn" data-act="e_close">✕</button></span></div>
        ${assetGrid(panel === 'to' ? f.to : f.a, panel === 'to' ? 'e_to' : 'e_asset')}`;
    }
    if (panel === 'date') {
      const d = f.t.slice(0, 10);
      const ym = calYm || d.slice(0, 7);
      const [Y, M] = ym.split('-').map(Number);
      const first = new Date(Y, M - 1, 1).getDay();
      const n = C.daysIn(Y, M);
      const today = C.todayStr();
      const y = C.parseDate(today); y.setDate(y.getDate() - 1);
      let cells = '';
      for (let i = 0; i < first; i++) cells += '<span></span>';
      for (let day = 1; day <= n; day++) {
        const ds = `${ym}-${String(day).padStart(2, '0')}`;
        const dow = (first + day - 1) % 7;
        cells += `<button class="calday${ds === d ? ' sel' : ''}${ds === today ? ' today' : ''}${dow === 0 ? ' sun' : dow === 6 ? ' sat' : ''}" data-act="e_calday" data-v="${ds}">${day}</button>`;
      }
      return `<div class="phead"><span>날짜</span><button class="iconbtn" data-act="e_close">✕</button></div>
        <div style="padding:8px 12px 12px">
          <div class="row between"><button class="iconbtn" data-act="e_calm" data-v="-1">‹</button><b>${Y}년 ${M}월</b><button class="iconbtn" data-act="e_calm" data-v="1">›</button></div>
          <div class="calgrid calhead">${C.DOW.map((w, i) => `<span class="${i === 0 ? 'sun' : i === 6 ? 'sat' : ''}">${w}</span>`).join('')}</div>
          <div class="calgrid">${cells}</div>
          <div class="row" style="gap:8px;margin-top:8px;align-items:center"><button class="btn sm sub" data-act="e_day" data-v="${today}">오늘</button><button class="btn sm sub" data-act="e_day" data-v="${C.ymd(y)}">어제</button>
            <span class="grow"></span>${S.cfg.showTime ? '' : '<span class="muted" style="font-size:12px">시간</span>'}<input id="e_time" type="time" style="width:auto;padding:6px 8px" value="${f.t.length > 10 ? f.t.slice(11, 16) : ''}"></div>
        </div>`;
    }
    if (panel === 'tag') {
      const known = [...new Set(['선결제', '실적제외', ...S.all.slice(0, 3000).flatMap(r => r.tags || [])])];
      return `<div class="phead"><span>태그</span><button class="iconbtn" data-act="e_close">✕</button></div>
        <div class="chips" style="padding:12px">${known.map(t => `<button class="chip ${(f.tags || []).includes(t) ? 'on' : ''}" data-act="e_tag" data-v="${esc(t)}">${esc(t)}</button>`).join('')}<button class="chip ghost" data-act="e_newtag">+ 새 태그</button></div>`;
    }
    if (panel === 'rep') {
      const ns = rep.mode === 'inst' ? [2, 3, 4, 5, 6, 10, 12, 24] : [2, 3, 4, 6, 12, 24];
      const v = C.evalAmount(f.amt);
      return `<div class="phead"><span>반복/할부</span><button class="iconbtn" data-act="e_close">✕</button></div>
        <div style="padding:12px">
          <div class="seg full" style="margin-bottom:10px">${[[null, '안 함'], ['inst', '할부'], ['rep', '반복']].map(([k, n]) => `<button class="${rep.mode === k ? 'on' : ''}" data-act="e_repmode" data-v="${k || ''}">${n}</button>`).join('')}</div>
          ${rep.mode ? `${rep.mode === 'rep' ? `<div class="seg full" style="margin-bottom:10px"><button class="${rep.cycle === 'month' ? 'on' : ''}" data-act="e_repcyc" data-v="month">매달</button><button class="${rep.cycle === 'week' ? 'on' : ''}" data-act="e_repcyc" data-v="week">매주</button></div>` : ''}
            <div class="chips">${ns.map(n => `<button class="chip ${rep.n === n ? 'on' : ''}" data-act="e_repn" data-v="${n}">${rep.mode === 'inst' ? `${n}개월` : `${n}회`}</button>`).join('')}</div>
            <div class="progress-note">${rep.mode === 'inst'
              ? `금액을 ${rep.n}개로 나눠 달마다 기록해요${Number.isFinite(v) ? ` (한 달 약 ${won(Math.floor(v / rep.n))}원)` : ''}. 내용 뒤에 (1/${rep.n}) 처럼 붙어요.`
              : `같은 기록을 ${rep.cycle === 'week' ? '매주' : '매달'} 같은 날로 ${rep.n}번 만들어요 (첫 기록 포함).`}</div>` : ''}
          <button class="btn sm block" data-act="e_close" style="margin-top:12px">확인</button>
        </div>`;
    }
    return '';
  };
  const benCard = () => {
    if (f.k !== 'e') return null;
    const a = S.amap.get(f.a);
    if (!a || !['credit', 'check'].includes(a.type)) return null;
    const cs = a.card || {};
    const bens = (cs.benefits || []).filter(b => C.benefitOn(b, cs) && b.type !== 'monthly');
    return bens.length ? a : null;
  };
  const benHtml = () => {
    const a = benCard();
    if (!a) return '';
    const cs = a.card || {};
    const st = C.benefitStatus(S.all, a, f.t.slice(0, 10), editing ? tx.id : null);
    const amt = C.evalAmount(f.amt);
    const guess = C.guessBenefit(a, { m: f.m, x: f.x, c: f.c });
    const sel = touched.ben ? (f.ben || null) : guess;
    const base = st.rows.find(r => r.b.base);
    const rows = st.rows.filter(r => !r.b.base && r.b.type !== 'monthly');
    const tc = Number(cs.totalCap) || 0;
    const usedKind = k => st.rows.filter(x => x.kind === k).reduce((s2, x) => s2 + x.amt, 0);
    const tcLeft = r => (tc ? Math.max(0, tc - usedKind(r.kind)) : Infinity);
    const left = r => {
      if (!r.active) return '실적 미달';
      if (r.maxCount) { const used = r.items.filter(i => i.v > 0).length; return used >= r.maxCount ? '다 씀' : `${r.maxCount - used}회 남음`; }
      if (r.cap) return r.amt >= r.cap ? '다 씀' : `${won(r.cap - r.amt)} 남음`;
      if (tc) return tcLeft(r) <= 0 ? '다 씀' : `합계 ${won(tcLeft(r))} 남음`;
      return '한도 없음';
    };
    const expect = r => {
      if (!r || !r.active || !Number.isFinite(amt) || amt <= 0) return 0;
      if (Number(r.b.minAmt) > 0 && amt < Number(r.b.minAmt)) return 0;
      if (r.b.type === 'fixed') { if (r.maxCount && r.items.filter(i => i.v > 0).length >= r.maxCount) return 0; return Math.min(Number(r.b.value) || 0, amt); }
      let v = Math.floor(amt * (Number(r.b.value) || 0) / 100);
      if (r.cap) v = Math.max(0, Math.min(v, r.cap - r.amt));
      if (tc) v = Math.max(0, Math.min(v, tcLeft(r)));
      return v;
    };
    const chip = (name, label, sub, dim) => `<button class="chip benchip ${sel === name || (!sel && name === '-' && touched.ben) ? 'on' : ''}" style="${dim && sel !== name ? 'opacity:.5' : ''}" data-act="e_ben" data-v="${esc(name)}">${esc(label)}${sub ? `<small>${esc(sub)}</small>` : ''}</button>`;
    const selRow = rows.find(r => r.b.name === sel) || (sel === '-' || !sel ? base : null);
    const ex = expect(selRow);
    const kindWord = selRow && selRow.kind === 'point' ? '적립' : '할인';
    let note = '';
    const exByCard = C.benefitExcluded(cs, { m: f.m, x: f.x, c: f.c });
    if (exByCard && !touched.ben) note = '이 결제는 카드의 혜택 계산에서 빼는 분류·키워드에 걸려서 자동으로는 혜택을 안 붙였어요. 혜택을 직접 고르면 그대로 계산돼요.';
    else if (selRow && Number(selRow.b.minAmt) > 0 && Number.isFinite(amt) && amt > 0 && amt < Number(selRow.b.minAmt)) note = `${won(selRow.b.minAmt)}원 이상 결제만 ${kindWord}돼요`;
    else if (selRow && ex > 0) note = `이번 ${kindWord} 예상 ${won(ex)}원`;
    else if (selRow && !selRow.active) note = `지난 실적 ${won(st.prevPerf)}원이라 이번 기간엔 ${kindWord}이 없어요`;
    return `<div class="erow erow2"><span class="elabel">혜택</span><div class="ecol">
      <div class="muted" style="font-size:12px">${touched.ben ? '직접 고름' : sel ? '내용 보고 자동으로 고름' : '골라주세요'}</div>
      <div class="chips" style="margin-top:6px">${rows.map(r => chip(r.b.name, r.b.name, left(r), !r.active || left(r) === '다 씀')).join('')}${chip('-', base ? base.b.name : '혜택 없음', base ? left(base) : '', false)}</div>
      ${note ? `<div class="muted" style="font-size:13px;margin-top:6px">${esc(note)}</div>` : ''}</div></div>`;
  };
  const pfHtml = () => {
    if (f.k !== 'e') return '';
    const a = S.amap.get(f.a);
    if (!a || !['credit', 'check'].includes(a.type)) return '';
    const mode = (f.tags || []).includes('실적제외') ? 'out' : f.pf === 'in' ? 'in' : 'auto';
    let note = '';
    if (mode === 'out') note = '이 결제는 실적에서 빼요';
    else if (mode === 'in') note = '카드 기준과 상관없이 실적에 넣어요';
    else if (editing) {
      const cs = a.card || {};
      const per = C.periodOf(f.t.slice(0, 10), cs.perfStartDay || 1);
      const st = C.cardPerformance(S.all, a, per);
      const ex = st.excluded.find(x => x.r.id === tx.id);
      note = ex ? `카드 기준으로 실적에서 빠질 것 같아요 · ${ex.reason}` : '지금은 실적에 들어가요';
    } else note = '저장하면 카드 기준대로 자동으로 정해져요';
    const b = (v, label) => `<button class="${mode === v ? 'on' : ''}" data-act="e_pf" data-v="${v}">${label}</button>`;
    return `<div class="erow erow2"><span class="elabel">실적</span><div class="ecol">
      <div class="seg full" style="width:210px;max-width:100%">${b('auto', '자동')}${b('out', '빼기')}${b('in', '넣기')}</div>
      <div class="muted" style="font-size:12px;margin-top:6px">${esc(note)}</div></div></div>`;
  };
  const line = (key, label, valueHtml, act, extra = '') => `<div class="erow ${panel === key ? 'on' : ''}" data-act="${act}" style="${panel === key ? `--ac:${accent()}` : ''}"><span class="elabel">${label}</span><span class="eval">${valueHtml}</span>${extra}</div>`;
  const draw = () => {
    const tagChips = (f.tags || []).map(t => `<button class="tag tagx" data-act="e_untag" data-v="${esc(t)}" title="태그 빼기">${esc(t)} <span aria-hidden="true">✕</span></button>`).join(' ');
    const favs = (S.cfg.favorites || []);
    return `
    ${preset.note ? `<div class="card" style="background:var(--accent-soft);margin-bottom:10px">${esc(preset.note)}</div>` : ''}
    <div class="ktabs">${[['i', '수입'], ['e', '지출'], ['t', '이체']].map(([k, n]) => `<button class="${f.k === k ? 'on k' + k : ''}" data-act="e_kind" data-v="${k}">${n}</button>`).join('')}${f.k === 'adj' ? '<button class="on">잔액조정</button>' : ''}</div>
    <div class="eform">
      ${line('date', '날짜', esc(fmtDate(f.t)), 'e_open_date', editing ? '' : `<button class="repbtn ${rep.mode ? 'on' : ''}" data-act="e_open_rep">🔁<br><small>${repLabel()}</small></button>`)}
      ${line('amt', '금액', amtDisp() || '<span class="ph">0</span>', 'e_open_amt')}
      ${isTr() ? '' : line('cat', '분류', f.c ? esc(f.c) : '<span class="ph">선택</span>', 'e_open_cat')}
      ${line('asset', isTr() ? '출금' : '자산', f.a ? esc(assetName(f.a)) : '<span class="ph">선택</span>', 'e_open_asset')}
      ${isTr() ? line('to', '입금', f.to ? esc(assetName(f.to)) : '<span class="ph">선택</span>', 'e_open_to') : ''}
      <div class="erow"><span class="elabel">내용</span><input id="e_memo" class="einput" value="${esc(f.m || '')}" autocomplete="off" autocorrect="off" placeholder=""><button class="iconbtn" data-act="e_togx" title="메모">${showX ? '🗒' : '❕'}</button></div>
      <div id="e_sug" class="sugbox"></div>
      ${showX ? `<div class="erow"><span class="elabel">메모</span><input id="e_x" class="einput" value="${esc(f.x || '')}" placeholder="추가로 적어둘 것"></div>` : ''}
      <div id="e_benbox">${benHtml()}</div>
      ${pfHtml()}
    </div>
    <div class="row" style="gap:8px;margin:12px 0;flex-wrap:wrap"><button class="chip ghost" data-act="e_open_tag">+ 태그</button>${tagChips}</div>
    ${panel ? '' : `
      <button class="btn block" data-act="esave">${editing ? '수정 저장' : '저장'}</button>
      ${!editing ? '<button class="btn sub block" data-act="esavenext" style="margin-top:8px">저장하고 계속 입력</button>' : ''}
      ${editing ? `<div class="eacts"><button class="btn sub" data-act="edel">🗑 삭제</button><button class="btn sub" data-act="ecopy">📋 복사하기</button><button class="btn sub" data-act="efavadd">☆ 자주사용</button></div>` : ''}
      ${editing && tx.src && tx.src !== 'app' ? `<div class="muted" style="text-align:center;margin-top:8px">가져온 기록 (${{ weple: '위플가계부', ventoy: '벤토이', pyeon: '편한가계부', bank: '엑셀 가져오기' }[tx.src] || tx.src})</div>` : ''}`}
    <div style="height:${panel === 'date' ? 400 : panel ? 330 : 20}px"></div>
    ${panel ? `<div class="epanel">${panelHtml()}</div>` : ''}`;
  };
  const title = () => editing ? `${KTITLE[f.k]} 수정` : KTITLE[f.k];
  const el = openSheet(title(), draw, null, { full: true, noTabs: true, headExtra: `<button class="iconbtn" data-act="e_fav" title="자주 쓰는 내역">⭐</button>` });
  const readText = () => {
    const m = el.querySelector('#e_memo'); if (m) f.m = m.value.trim();
    const x = el.querySelector('#e_x'); if (x) f.x = x.value.trim();
    const d = el.querySelector('#e_date'), tm = el.querySelector('#e_time');
    if (d && d.value) f.t = d.value + (tm && tm.value ? ` ${tm.value}` : '');
    else if (tm && tm.value) f.t = f.t.slice(0, 10) + ` ${tm.value}`;
  };
  const bindMemo = () => {
    const m = el.querySelector('#e_memo');
    if (!m) return;
    m.addEventListener('focus', () => { if (panel) { readText(); panel = null; redraw(true); } });
    const sug = el.querySelector('#e_sug');
    let sugList = [];
    const showSug = () => {
      sugList = C.suggestMemos(S.memoStats || [], m.value, f.k);
      if (!sug) return;
      sug.innerHTML = sugList.map((o, i) => `<div class="sugrow" data-i="${i}"><span class="sugm">${esc(o.m)}</span><span class="sugs">${esc([o.c, S.amap.get(o.a) ? S.amap.get(o.a).name : '', o.amt ? won(o.amt) + '원' : ''].filter(Boolean).join(' · '))}</span></div>`).join('');
    };
    const pickSug = o => {
      readText();
      f.m = o.m;
      if (!touched.c && o.c && o.k === f.k) f.c = o.c;
      if (!touched.a && o.a && S.amap.get(o.a) && !S.amap.get(o.a).closed) f.a = o.a;
      if (f.k === 't' && o.to && !f.to) f.to = o.to;
      if ((f.amt === '' || f.amt == null) && o.amt) f.amt = String(o.amt);
      redraw();
    };
    if (sug) sug.addEventListener('pointerdown', e => {
      const row = e.target.closest('.sugrow');
      if (!row) return;
      e.preventDefault();
      const o = sugList[+row.dataset.i];
      if (o) pickSug(o);
    });
    m.addEventListener('blur', () => setTimeout(() => { if (sug && document.activeElement !== m) sug.innerHTML = ''; }, 200));
    m.addEventListener('input', () => {
      showSug();
      if (touched.ben) return;
      f.m = m.value.trim(); const box = el.querySelector('#e_benbox'); if (box) box.innerHTML = benHtml();
    });
    m.addEventListener('change', e => {
      const hit = S.memoIdx.get(e.target.value.trim());
      if (!hit) return;
      readText();
      if (!touched.c && hit.k === f.k && hit.c) f.c = hit.c;
      if (!touched.a && hit.a && S.amap.get(hit.a) && !S.amap.get(hit.a).closed) f.a = hit.a;
      if (f.k === 't' && hit.to && !f.to) f.to = hit.to;
      redraw();
    });
    const d = el.querySelector('#e_date'), tm = el.querySelector('#e_time');
    if (d) d.addEventListener('change', () => { readText(); el.querySelector('.erow.on .eval').textContent = fmtDate(f.t); });
    if (tm) tm.addEventListener('change', () => { readText(); el.querySelector('.erow.on .eval').textContent = fmtDate(f.t); });
  };
  const redraw = (keepFocus) => {
    const b = el.querySelector('.sheetbody'); const sc = b.scrollTop;
    const focusMemo = keepFocus && document.activeElement && document.activeElement.id === 'e_memo';
    b.innerHTML = draw(); b.scrollTop = sc;
    el.querySelector('.sheethead h2').textContent = title();
    bindMemo();
    if (focusMemo) { const m = el.querySelector('#e_memo'); m.focus(); m.setSelectionRange(m.value.length, m.value.length); }
  };
  bindMemo();
  const open = p => { readText(); if (document.activeElement) document.activeElement.blur(); panel = panel === p ? null : p; redraw(); };
  const next = () => {
    if (isTr()) { panel = !f.a ? 'asset' : !f.to ? 'to' : null; }
    else panel = !f.c ? 'cat' : (!f.a ? 'asset' : null);
    redraw();
    if (!panel) setTimeout(() => { const m = el.querySelector('#e_memo'); if (m && !f.m) m.focus(); }, 30);
  };
  const buildRecords = (base) => {
    if (!rep.mode || editing) return [base];
    const out = [];
    const d0 = C.parseDate(base.t);
    const time = base.t.length > 10 ? base.t.slice(10) : '';
    const n = rep.n;
    const each = rep.mode === 'inst' ? Math.floor(base.amt / n) : base.amt;
    const first = rep.mode === 'inst' ? base.amt - each * (n - 1) : base.amt;
    for (let i = 0; i < n; i++) {
      let ds;
      if (rep.mode === 'rep' && rep.cycle === 'week') { const d = new Date(d0); d.setDate(d.getDate() + 7 * i); ds = C.ymd(d); }
      else { const ym = C.addMonths(base.t.slice(0, 7), i); ds = `${ym}-${pad(Math.min(d0.getDate(), C.daysIn(+ym.slice(0, 4), +ym.slice(5))))}`; }
      const r = { ...base, id: i === 0 ? base.id : rid(), t: ds + time, amt: i === 0 ? first : each };
      if (rep.mode === 'inst') r.m = `${base.m || base.c || ''} (${i + 1}/${n})`.trim();
      out.push(r);
    }
    return out;
  };
  const save = async (keepGoing) => {
    readText();
    const amt = C.evalAmount(f.amt);
    if (!Number.isFinite(amt) || amt === 0) { toast('금액을 입력해주세요'); panel = 'amt'; redraw(); return; }
    if (!f.t || f.t.length < 10) { toast('날짜를 입력해주세요'); return; }
    if (!f.a) { toast('자산을 골라주세요'); panel = 'asset'; redraw(); return; }
    if (isTr() && (!f.to || f.to === f.a)) { toast('입금 자산을 골라주세요'); panel = 'to'; redraw(); return; }
    if ((f.k === 'e' || f.k === 'i') && !f.c) { toast('분류를 골라주세요'); panel = 'cat'; redraw(); return; }
    const rec = { id: f.id, t: f.t, k: f.k, amt, a: f.a, src: f.src || 'app' };
    if (isTr()) rec.to = f.to;
    if (f.k === 'e' || f.k === 'i' || (f.k === 'adj' && f.c)) rec.c = f.c;
    if (f.m) rec.m = f.m;
    if (f.tags && f.tags.length) rec.tags = f.tags;
    if (f.x) rec.x = f.x;
    if (f.pf === 'in' && !(rec.tags || []).includes('실적제외')) rec.pf = 'in';
    if (touched.ben && f.ben && benCard()) rec.ben = f.ben;
    S.lastAsset = f.a;
    const recs = buildRecords(rec);
    if (!keepGoing) closeSheet();
    if (recs.length > 1) await addRecords(recs, null);
    else { await saveTx(rec, editing ? tx : null); budgetToast(rec, editing ? '수정했어요' : '저장했어요'); }
    if (keepGoing) {
      f.id = rid(); f.amt = ''; f.m = ''; f.x = ''; f.tags = []; touched.c = false; touched.ben = false; f.ben = null; rep.mode = null;
      panel = 'amt'; redraw();
    }
  };
  // 키보드로 금액 입력 (PC)
  const onKey = e => {
    if (!el.isConnected) { document.removeEventListener('keydown', onKey); return; }
    if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
    const tg = e.target;
    if (tg && tg.matches && tg.matches('input, textarea, select')) return;
    const bgs = document.querySelectorAll('.sheetbg');
    if (bgs[bgs.length - 1] !== el) return; // 위에 다른 창이 떠 있으면 무시
    const map = { '*': '×', 'x': '×', '/': '÷', '+': '+', '-': '-', '.': '.', '=': '=', 'Enter': '확인', 'Backspace': '⌫' };
    let k = /^[0-9]$/.test(e.key) ? e.key : map[e.key];
    if (e.key === 'Escape' && panel) { e.preventDefault(); readText(); panel = null; redraw(); return; }
    if (!k) return;
    if (panel !== 'amt') {
      if (!/^[0-9]$/.test(e.key)) return; // 숫자를 치면 금액 칸으로
      open('amt');
    }
    e.preventDefault();
    el._local.e_key({ dataset: { v: k } });
  };
  document.addEventListener('keydown', onKey);
  el._local = {
    e_kind: t => { readText(); f.k = t.dataset.v; if (!isTr() && !cats(f.k).includes(f.c)) f.c = ''; panel = null; redraw(); },
    e_open_date: () => open('date'), e_open_amt: () => open('amt'), e_open_cat: () => open('cat'),
    e_open_asset: () => open('asset'), e_open_to: () => open('to'), e_open_tag: () => open('tag'), e_open_rep: () => open('rep'),
    e_close: () => { readText(); panel = null; redraw(); },
    e_ben: t => {
      readText();
      const v = t.dataset.v;
      if (touched.ben && f.ben === v) { touched.ben = false; f.ben = null; } // 다시 누르면 자동으로
      else { touched.ben = true; f.ben = v; }
      const box = el.querySelector('#e_benbox'); if (box) box.innerHTML = benHtml();
    },
    e_day: t => { readText(); f.t = t.dataset.v + (f.t.length > 10 ? f.t.slice(10) : ''); calYm = null; panel = f.amt ? null : 'amt'; redraw(); },
    e_calday: t => { readText(); f.t = t.dataset.v + (f.t.length > 10 ? f.t.slice(10) : ''); calYm = null; panel = f.amt ? null : 'amt'; redraw(); },
    e_calm: t => {
      readText();
      const [Y, M] = (calYm || f.t.slice(0, 7)).split('-').map(Number);
      const dt = new Date(Y, M - 1 + Number(t.dataset.v), 1);
      calYm = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
      redraw();
    },
    e_key: t => {
      const k = t.dataset.v;
      if (k === '확인' || k === '=') {
        const v = C.evalAmount(f.amt);
        if (f.amt !== '' && Number.isFinite(v)) f.amt = String(v);
        if (k === '확인') return next();
      } else if (k === '⌫') f.amt = f.amt.slice(0, -1);
      else if ('+-×÷'.includes(k)) { if (f.amt === '' && k !== '-') return; f.amt = f.amt.replace(/[+\-×÷*/]$/, '') + (k === '×' ? '*' : k === '÷' ? '/' : k); if (f.amt === '') f.amt = '-'; }
      else f.amt = (f.amt === '0' ? '' : f.amt) + k;
      const ev = el.querySelector('.erow.on .eval'); if (ev) ev.innerHTML = amtDisp() || '<span class="ph">0</span>';
      const bb = el.querySelector('#e_benbox'); if (bb) bb.innerHTML = benHtml();
    },
    e_cat: t => { f.c = t.dataset.v; touched.c = true; next(); },
    e_asset: t => { if (f.a !== t.dataset.v) { touched.ben = false; f.ben = null; } f.a = t.dataset.v; touched.a = true; next(); },
    e_to: t => { f.to = t.dataset.v; next(); },
    e_pf: t => {
      readText();
      const v = t.dataset.v;
      f.tags = (f.tags || []).filter(x => x !== '실적제외');
      delete f.pf;
      if (v === 'out') f.tags.push('실적제외');
      if (v === 'in') f.pf = 'in';
      redraw();
    },
    e_untag: t => { readText(); f.tags = (f.tags || []).filter(x => x !== t.dataset.v); redraw(); },
    e_tag: t => { const v = t.dataset.v; f.tags = (f.tags || []).includes(v) ? f.tags.filter(x => x !== v) : [...(f.tags || []), v]; redraw(); },
    e_newtag: () => { const v = (prompt('태그 이름') || '').trim(); if (v && !(f.tags || []).includes(v)) f.tags = [...(f.tags || []), v]; redraw(); },
    e_newcat: async () => {
      const v = (prompt(`새 ${f.k === 'i' ? '수입' : '지출'} 분류 이름`) || '').trim();
      if (!v) return;
      const key = f.k === 'i' ? 'income' : 'expense';
      if (!S.cfg.categories[key].includes(v)) { S.cfg.categories[key].push(v); await saveCfg(); }
      f.c = v; touched.c = true; next();
    },
    e_catmgr: () => openCatMgr(),
    e_assetmgr: () => openAssetMgr(),
    e_addasset: () => openAssetEdit(),
    e_togx: () => { readText(); showX = !showX; redraw(); if (showX) setTimeout(() => el.querySelector('#e_x').focus(), 30); },
    e_repmode: t => { rep.mode = t.dataset.v || null; if (rep.mode === 'inst' && ![2, 3, 4, 5, 6, 10, 12, 24].includes(rep.n)) rep.n = 3; redraw(); },
    e_repcyc: t => { rep.cycle = t.dataset.v; redraw(); },
    e_repn: t => { rep.n = +t.dataset.v; redraw(); },
    e_fav: () => {
      readText();
      const favs = S.cfg.favorites || [];
      const sh = openSheet('자주 쓰는 내역', () => `<div class="card">${favs.map((x, i) => `<div class="catrow row" data-act="fv_use" data-i="${i}"><div class="grow"><div>${esc(x.m || x.c || '')}</div><div class="muted">${KTITLE[x.k]} · ${esc(x.c || '')} · ${esc(assetName(x.a))}</div></div><span class="num">${x.amt ? won(x.amt) : ''}</span></div>`).join('') || '<div class="empty" style="padding:16px 0">아직 없어요</div>'}</div>
        ${f.k !== 'adj' ? '<button class="btn sub block" data-act="fv_add">지금 입력 중인 내용을 추가</button>' : ''}`);
      sh._local = {
        fv_use: t => { const x = favs[+t.dataset.i]; Object.assign(f, { k: x.k, c: x.c || '', a: x.a || f.a, to: x.to || '', m: x.m || '', tags: x.tags ? [...x.tags] : [] }); if (x.amt) f.amt = String(x.amt); touched.c = true; touched.a = true; closeSheet(); panel = f.amt ? null : 'amt'; redraw(); },
        fv_add: async () => { const amt = C.evalAmount(f.amt); S.cfg.favorites = [...favs, { k: f.k, c: f.c || null, a: f.a || null, to: f.to || null, m: f.m || '', tags: f.tags || [], amt: Number.isFinite(amt) && amt ? amt : null }]; await saveCfg(); closeSheet(); toast('자주 쓰는 내역에 추가했어요'); },
      };
    },
    ecopy: () => {
      readText();
      let mode = 'today';
      try { mode = localStorage.getItem('cb_copyMode') || 'today'; } catch (e) { /* 무시 */ }
      const opt = (v, label) => `<div class="catrow row copyopt" data-act="cp_pick" data-v="${v}" style="cursor:pointer"><div class="grow" style="${mode === v ? 'color:var(--exp);font-weight:600' : ''}">${label}</div>${mode === v ? '<span style="color:var(--exp)">✓</span>' : ''}</div>`;
      const sh = openSheet('복사하기', () => `<div class="card">${opt('today', '오늘 날짜로 복사')}${opt('orig', '작성한 날짜로 복사')}</div>
        <button class="btn block" data-act="cp_ok">확인</button>`);
      sh._local = {
        cp_pick: t => { mode = t.dataset.v; try { localStorage.setItem('cb_copyMode', mode); } catch (e) { /* 무시 */ } sh.querySelector('.sheetbody').innerHTML = sh._draw(); },
        cp_ok: () => {
          const pre = { k: f.k, a: f.a, to: f.to, c: f.c, m: f.m, x: f.x, amt: C.evalAmount(f.amt), tags: (f.tags || []).filter(t => t !== '실적제외') };
          if (mode === 'orig') pre.t = f.t;
          closeSheet(); closeSheet();
          setTimeout(() => openEntry(null, pre), 150); // 뒤로가기 처리가 끝난 뒤에 열기
        },
      };
    },
    efavadd: async () => {
      readText();
      const amt = C.evalAmount(f.amt);
      const favs = S.cfg.favorites || [];
      if (favs.some(x => x.k === f.k && (x.m || '') === (f.m || '') && (x.c || null) === (f.c || null) && (x.a || null) === (f.a || null))) { toast('이미 자주 쓰는 내역에 있어요'); return; }
      S.cfg.favorites = [...favs, { k: f.k, c: f.c || null, a: f.a || null, to: f.to || null, m: f.m || '', tags: f.tags || [], amt: Number.isFinite(amt) && amt ? amt : null }];
      await saveCfg();
      toast('자주 쓰는 내역에 추가했어요 (⭐에서 불러와요)');
    },
    edel: async () => { if (!confirm('이 기록을 삭제할까요?')) return; closeSheet(); await saveTx(null, tx); toast('삭제했어요'); },
    esave: () => save(false),
    esavenext: () => save(true),
  };
  // 새 기록은 금액부터
  if (!editing && (f.amt === '' || f.amt == null)) { panel = 'amt'; redraw(); }
}

// ---------------- 검색 / 필터 ----------------
function openSearch() {
  let q = S._q || '';
  const el = openSheet('검색', () => `
    <input id="sq" value="${esc(q)}" placeholder="내용, 분류, 자산, 금액으로 검색" autocomplete="off">
    <div id="sres" style="margin-top:10px"></div>`, el => {
    const inp = el.querySelector('#sq');
    const run = () => {
      q = inp.value.trim(); S._q = q;
      const box = el.querySelector('#sres');
      if (!q) { box.innerHTML = '<div class="muted" style="text-align:center;padding:20px">전체 기간에서 찾아요</div>'; return; }
      const num = Number(q.replace(/,/g, ''));
      const res = S.all.filter(r => (r.m && r.m.includes(q)) || (r.x && r.x.includes(q)) || r.c === q || assetName(r.a) === q || (r.tags || []).includes(q) || (Number.isFinite(num) && num !== 0 && Math.abs(r.amt) === num));
      const exp = res.filter(r => r.k === 'e').reduce((s, r) => s + r.amt, 0);
      const inc = res.filter(r => r.k === 'i').reduce((s, r) => s + r.amt, 0);
      box.innerHTML = `<div class="muted" style="margin:0 4px 8px">${res.length}건 · 지출 ${won(exp)} · 수입 ${won(inc)}${res.length > 300 ? ' · 최근 300건 표시' : ''}</div>` + dayBlocks(res.slice(0, 300), S.cfg.statsExclude);
    };
    let tmr;
    inp.addEventListener('input', () => { clearTimeout(tmr); tmr = setTimeout(run, 200); });
    run();
    if (!S.oldLoaded) ensureOld().then(() => { if (inp.isConnected) run(); }); // 옛날 기록까지 찾기
    setTimeout(() => inp.focus(), 50);
  });
  el._refresh = null;
}

// ---------------- 분류 관리 ----------------
function openCatMgr() {
  let kind = 'expense';
  const el = openSheet('분류 관리', () => {
    const list = S.cfg.categories[kind];
    const cnt = new Map();
    for (const r of S.all) if (r.c) cnt.set(r.c, (cnt.get(r.c) || 0) + 1);
    return `<div class="seg full" style="margin-bottom:10px"><button class="${kind === 'expense' ? 'on' : ''}" data-act="ck" data-v="expense">지출</button><button class="${kind === 'income' ? 'on' : ''}" data-act="ck" data-v="income">수입</button></div>
      <div class="card">${list.map((c, i) => `<div class="catrow row">
        <div class="grow">${esc(c)} <span class="muted">${(cnt.get(c) || 0).toLocaleString()}건</span>${S.cfg.statsExclude.includes(c) ? ' <span class="tag" style="background:var(--line);color:var(--sub)">통계제외</span>' : ''}</div>
        <button class="iconbtn" data-act="cup" data-i="${i}">↑</button><button class="iconbtn" data-act="cdown" data-i="${i}">↓</button>
        <button class="iconbtn" data-act="cmenu" data-i="${i}">⋯</button></div>`).join('')}</div>
      <button class="btn block" data-act="cadd">+ 분류 추가</button>
      <div class="progress-note">⋯ 를 누르면 이름 바꾸기, 통계 제외, 삭제를 할 수 있어요. 이름을 바꾸면 지난 기록도 모두 바뀌어요.</div>`;
  });
  const move = async (i, d) => {
    const l = S.cfg.categories[kind];
    const j = i + d;
    if (j < 0 || j >= l.length) return;
    [l[i], l[j]] = [l[j], l[i]];
    await saveCfg(); redrawTop();
  };
  const redrawTop = () => { el.querySelector('.sheetbody').innerHTML = el._draw(); };
  el._local = {
    ck: t => { kind = t.dataset.v; redrawTop(); },
    cup: t => move(+t.dataset.i, -1),
    cdown: t => move(+t.dataset.i, 1),
    cadd: async () => {
      const v = (prompt('새 분류 이름') || '').trim();
      if (!v) return;
      if (S.cfg.categories[kind].includes(v)) { toast('이미 있어요'); return; }
      S.cfg.categories[kind].push(v); await saveCfg(); redrawTop();
    },
    cmenu: t => openCatMenu(kind, S.cfg.categories[kind][+t.dataset.i], redrawTop),
  };
}

function openCatMenu(kind, name, after) {
  const ex = S.cfg.statsExclude.includes(name);
  const el = openSheet(name, () => `
    <div class="card menu">
      <button class="mi" data-act="cm_rename"><span class="ic">✎</span>이름 바꾸기 / 다른 분류와 합치기</button>
      <button class="mi" data-act="cm_ex"><span class="ic">📊</span>${ex ? '통계에 다시 포함' : '통계에서 제외'}</button>
      <button class="mi exp" data-act="cm_del"><span class="ic">🗑</span>삭제</button>
    </div>
    <div class="progress-note">통계에서 제외하면 내역 합계와 통계의 수입·지출에서 빠져요. 자금관리처럼 실제 소비가 아닌 분류에 쓰면 좋아요.</div>`);
  el._local = {
    cm_rename: async () => { closeSheet(); await renameCategory(kind, name); after && after(); },
    cm_ex: async () => {
      closeSheet();
      S.cfg.statsExclude = ex ? S.cfg.statsExclude.filter(x => x !== name) : [...S.cfg.statsExclude, name];
      await saveCfg(); rebuild(); render(); after && after();
    },
    cm_del: async () => { closeSheet(); await deleteCategory(kind, name); after && after(); },
  };
}

async function renameCategory(kind, name, forced) {
  await ensureOld(); // 옛날 기록까지 바꾸도록
  const nv = forced || (prompt(`'${name}' 새 이름 (기존 분류 이름을 넣으면 합쳐져요)`, name) || '').trim();
  if (!nv || nv === name) return;
  const k = kind === 'income' ? 'i' : 'e';
  const l = S.cfg.categories[kind];
  if (l.includes(nv)) l.splice(l.indexOf(name), 1); else l[l.indexOf(name)] = nv;
  if (S.cfg.statsExclude.includes(name)) S.cfg.statsExclude = [...new Set(S.cfg.statsExclude.map(x => x === name ? nv : x))];
  for (const b of S.cfg.budgets || []) b.cats = [...new Set(b.cats.map(c => (c === name && k === 'e') ? nv : c))];
  const changed = new Map();
  for (const [ym, list] of S.months) {
    let hit = false;
    const nl = list.map(r => { if (r.k === k && r.c === name) { hit = true; return { ...r, c: nv }; } return r; });
    if (hit) { changed.set(ym, nl); S.months.set(ym, nl); }
  }
  await saveCfg();
  await writeMonthsBulk(changed);
  rebuild(); render();
  toast(`${changed.size}개월 기록을 바꿨어요`);
}
async function deleteCategory(kind, name) {
  await ensureOld();
  const k = kind === 'income' ? 'i' : 'e';
  const used = S.all.filter(r => r.k === k && r.c === name).length;
  if (used) {
    const to = (prompt(`'${name}' 기록이 ${used}건 있어요. 옮길 분류 이름을 입력하세요\n(${S.cfg.categories[kind].filter(x => x !== name).slice(0, 12).join(', ')}…)`) || '').trim();
    if (!to) return;
    if (!S.cfg.categories[kind].includes(to)) { toast('없는 분류예요'); return; }
    await renameCategory(kind, name, to);
  } else {
    if (!confirm(`'${name}' 분류를 삭제할까요?`)) return;
    S.cfg.categories[kind] = S.cfg.categories[kind].filter(x => x !== name);
    await saveCfg();
  }
}

// ---------------- 자산 관리 ----------------
function openAssetMgr() {
  const el = openSheet('자산 관리', () => `
    <div class="card">${sortedAssets().map((a, i) => `<div class="catrow row">
      <div class="grow"><div>${esc(a.name)} ${a.closed ? '<span class="tag" style="background:var(--line);color:var(--sub)">해지</span>' : ''}</div><div class="muted">${C.typeName(a.type)}${a.type === 'check' && a.linked ? ` · ${esc(assetName(a.linked))} 연결` : ''}</div></div>
      <button class="iconbtn" data-act="aup" data-i="${i}">↑</button><button class="iconbtn" data-act="adown" data-i="${i}">↓</button>
      <button class="iconbtn" data-act="assetedit" data-id="${a.id}">✎</button></div>`).join('')}</div>
    <button class="btn block" data-act="assetedit">+ 자산 추가</button>`);
  const move = async (i, d) => {
    const l = sortedAssets();
    const j = i + d;
    if (j < 0 || j >= l.length) return;
    [l[i], l[j]] = [l[j], l[i]];
    l.forEach((a, idx) => { a.order = idx; });
    await saveCfg(); rebuild(); render();
  };
  el._local = { aup: t => move(+t.dataset.i, -1), adown: t => move(+t.dataset.i, 1) };
}

function openAssetEdit(id) {
  const a = id ? JSON.parse(JSON.stringify(S.amap.get(id))) : { id: 'a' + rid(6), name: '', type: 'bank', closed: false, order: S.cfg.assets.length };
  const used = id ? S.all.filter(r => r.a === id || r.to === id).length : 0;
  const el = openSheet(id ? '자산 설정' : '자산 추가', () => `
    <div class="card">
      <div class="field"><label>이름</label><input id="an" value="${esc(a.name)}"></div>
      <div class="field"><label>종류</label><select id="at">${C.ASSET_TYPES.map(([k, n]) => `<option value="${k}" ${a.type === k ? 'selected' : ''}>${n}</option>`).join('')}</select></div>
      <div class="field" id="linkbox"><label>연결 계좌 (체크카드)</label><select id="al"><option value="">없음</option>${sortedAssets().filter(x => x.id !== a.id && ['bank', 'cash', 'pay'].includes(x.type)).map(x => `<option value="${x.id}" ${a.linked === x.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select><div class="muted">연결하면 체크카드 지출이 그 계좌 잔액에서 빠져요</div></div>
      <label class="row" style="margin:6px 0 14px"><input id="ac" type="checkbox" style="width:auto" ${a.closed ? 'checked' : ''}> 해지·숨김 (입력 목록에서 빠지고 기록은 남아요)</label>
      <button class="btn block" data-act="asave">저장</button>
      ${id ? `<button class="btn danger block" data-act="adel" style="margin-top:8px">삭제</button><div class="muted" style="margin-top:6px">기록 ${used.toLocaleString()}건${used ? ' · 기록이 있으면 삭제 대신 해지를 쓰세요' : ''}</div>` : ''}
    </div>`, el => {
    const sync = () => { el.querySelector('#linkbox').classList.toggle('hidden', el.querySelector('#at').value !== 'check'); };
    el.querySelector('#at').addEventListener('change', sync); sync();
  });
  el._local = {
    asave: async () => {
      a.name = el.querySelector('#an').value.trim();
      a.type = el.querySelector('#at').value;
      a.closed = el.querySelector('#ac').checked;
      const l = el.querySelector('#al').value;
      if (a.type === 'check' && l) a.linked = l; else delete a.linked;
      if (!a.name) { toast('이름을 입력해주세요'); return; }
      const i = S.cfg.assets.findIndex(x => x.id === a.id);
      if (i >= 0) S.cfg.assets[i] = { ...S.cfg.assets[i], ...a, ...(a.linked ? {} : { linked: null }) };
      else S.cfg.assets.push(a);
      closeSheet(); await saveCfg(); rebuild(); render(); toast('저장했어요');
    },
    adel: async () => {
      if (used) { toast('기록이 있어서 삭제할 수 없어요. 해지로 바꿔주세요.'); return; }
      if (!confirm(`'${a.name}' 자산을 삭제할까요?`)) return;
      S.cfg.assets = S.cfg.assets.filter(x => x.id !== a.id);
      closeSheet(); await saveCfg(); rebuild(); render();
    },
  };
}

// ---------------- 내용 찾아 바꾸기 ----------------
function cleanText(t) {
  return t.replace(/#(?=\s|$|#)/g, '').replace(/\(\s*\)/g, '').replace(/[ \t]{2,}/g, ' ').replace(/^[\s,+/]+|[\s,+/]+$/g, '').trim();
}
function replaceIn(t, find, to) {
  if (!t || !t.includes(find)) return t;
  const out = t.split(find).join(to);
  return to ? out.replace(/[ \t]{2,}/g, ' ').trim() : cleanText(out);
}
function openReplace() {
  const st = { find: '', to: '', m: true, x: true, skip: new Set() };
  const matches = () => st.find ? S.all.filter(r => (st.m && r.m && r.m.includes(st.find)) || (st.x && r.x && r.x.includes(st.find))) : [];
  const hl = t => esc(t).split(esc(st.find)).join(`<mark>${esc(st.find)}</mark>`);
  const el = openSheet('내용 찾아 바꾸기', () => {
    const list = matches();
    const on = list.filter(r => !st.skip.has(r.id)).length;
    return `<div class="card">
        <div class="field"><label>찾을 말</label><input id="rf" value="${esc(st.find)}" placeholder="예: 바꿀 이름" autocomplete="off"></div>
        <div class="field"><label>바꿀 말 (비우면 지우기)</label><input id="rt" value="${esc(st.to)}" placeholder="비우면 지워요" autocomplete="off"></div>
        <div class="row" style="gap:16px;margin-bottom:6px">
          <label class="row"><input id="rm" type="checkbox" style="width:auto" ${st.m ? 'checked' : ''}> 내용</label>
          <label class="row"><input id="rx" type="checkbox" style="width:auto" ${st.x ? 'checked' : ''}> 메모</label>
        </div>
        <div class="muted">지우면 남는 빈칸, 빈 #, 빈 괄호도 같이 정리해요. 다른 단어 안에 같은 글자가 있으면 그것도 바뀌니까 아래 목록에서 빼고 싶은 건 체크를 풀어주세요.</div>
      </div>
      ${st.find ? `<div class="row between" style="margin:4px 4px 8px"><span class="muted">${list.length.toLocaleString()}건 찾음 · ${on.toLocaleString()}건 바꿈</span>${list.length ? `<span><button class="link" data-act="rp_all">모두 선택</button> · <button class="link" data-act="rp_none">모두 해제</button></span>` : ''}</div>
      <div class="day">${list.slice(0, 500).map(r => {
        const after = [st.m ? replaceIn(r.m || '', st.find, st.to) : (r.m || ''), st.x ? replaceIn(r.x || '', st.find, st.to) : (r.x || '')].filter(Boolean).join(' · ');
        const before = [r.m, r.x].filter(Boolean).join(' · ');
        const sel = !st.skip.has(r.id);
        return `<div class="item" data-act="rp_tog" data-id="${r.id}"><span class="cbox ${sel ? 'on' : ''}">${sel ? '✓' : ''}</span><div class="grow"><div class="t1" style="white-space:normal">${hl(before)}</div><div class="t2" style="white-space:normal">→ ${esc(after) || '(빈 내용)'}</div></div><div class="muted" style="font-size:11px;text-align:right">${r.t.slice(2, 10).replace(/-/g, '.')}<br>${won(r.amt)}</div></div>`;
      }).join('')}${list.length > 500 ? `<div class="item muted">… 나머지 ${list.length - 500}건도 같이 바뀌어요</div>` : ''}</div>
      ${list.length ? `<button class="btn block" data-act="rp_go" ${on ? '' : 'disabled'}>${on.toLocaleString()}건 ${st.to ? '바꾸기' : '지우기'}</button>` : ''}` : ''}
      ${S._undo ? `<button class="btn sub block" data-act="rp_undo" style="margin-top:8px">방금 바꾼 것 되돌리기 (${S._undo.count}건)</button>` : ''}`;
  }, el => bind(el));
  const redraw = () => { const b = el.querySelector('.sheetbody'); const sc = b.scrollTop; b.innerHTML = el._draw(); b.scrollTop = sc; bind(el); };
  let tmr;
  function bind(el) {
    const f = el.querySelector('#rf'), t = el.querySelector('#rt');
    const upd = () => { clearTimeout(tmr); tmr = setTimeout(() => { const pos = document.activeElement && document.activeElement.id; st.find = f.value; st.to = t.value; st.skip.clear(); redraw(); if (pos) { const e = el.querySelector('#' + pos); if (e) { e.focus(); e.setSelectionRange(e.value.length, e.value.length); } } }, 350); };
    f.addEventListener('input', upd); t.addEventListener('input', upd);
    el.querySelector('#rm').addEventListener('change', e => { st.m = e.target.checked; redraw(); });
    el.querySelector('#rx').addEventListener('change', e => { st.x = e.target.checked; redraw(); });
  }
  el._local = {
    rp_tog: t => { const id = t.dataset.id; if (st.skip.has(id)) st.skip.delete(id); else st.skip.add(id); redraw(); },
    rp_all: () => { st.skip.clear(); redraw(); },
    rp_none: () => { matches().forEach(r => st.skip.add(r.id)); redraw(); },
    rp_go: async () => {
      st.find = el.querySelector('#rf').value; st.to = el.querySelector('#rt').value;
      if (!st.find) return;
      await ensureOld();
      const ids = new Set(matches().filter(r => !st.skip.has(r.id)).map(r => r.id));
      if (!ids.size) return;
      if (!confirm(`'${st.find}'을(를) ${st.to ? `'${st.to}'(으)로 바꿔요` : '지워요'}. ${ids.size.toLocaleString()}건, 진행할까요?`)) return;
      const changed = new Map(), undo = new Map();
      for (const [ym, list] of S.months) {
        if (!list.some(r => ids.has(r.id))) continue;
        undo.set(ym, list);
        const nl = list.map(r => {
          if (!ids.has(r.id)) return r;
          const n = { ...r };
          if (st.m && n.m) { n.m = replaceIn(n.m, st.find, st.to); if (!n.m) delete n.m; }
          if (st.x && n.x) { n.x = replaceIn(n.x, st.find, st.to); if (!n.x) delete n.x; }
          return n;
        });
        changed.set(ym, nl); S.months.set(ym, nl);
      }
      for (const fv of S.cfg.favorites || []) if (fv.m && fv.m.includes(st.find)) fv.m = replaceIn(fv.m, st.find, st.to);
      rebuild(); render();
      await writeMonthsBulk(changed);
      await saveCfg();
      S._undo = { months: undo, count: ids.size };
      const msg = `${ids.size.toLocaleString()}건 ${st.to ? '바꿨어요' : '지웠어요'}`;
      st.find = ''; st.to = ''; st.skip.clear();
      redraw();
      toast(msg);
    },
    rp_undo: async () => {
      if (!S._undo) return;
      if (!confirm('방금 바꾼 기록을 원래대로 돌릴까요?')) return;
      for (const [ym, l] of S._undo.months) S.months.set(ym, l);
      await writeMonthsBulk(S._undo.months);
      S._undo = null;
      rebuild(); render(); redraw();
      toast('되돌렸어요');
    },
  };
}

// ---------------- 날짜 고르기 ----------------
function openPicker(k, yearOnly, cb, curYm) {
  const cur = curYm ? curYm : k === 'list' ? S.ym : k === 'stat' ? (yearOnly ? `${S.statYear}-01` : S.statYm) : (S.assetYm || C.todayStr().slice(0, 7));
  const nowYm = C.todayStr().slice(0, 7);
  const firstY = S.all.length ? +S.all[S.all.length - 1].t.slice(0, 4) : +nowYm.slice(0, 4);
  const lastY = Math.max(+nowYm.slice(0, 4), S.all.length ? +S.all[0].t.slice(0, 4) : 0);
  let py = +cur.slice(0, 4);
  const has = new Set(S.months.keys());
  const apply = ym => {
    if (cb) { closeSheet(); cb(ym); return; }
    if (k === 'list') S.ym = yearOnly ? `${ym.slice(0, 4)}${S.ym.slice(4)}` : ym;
    else if (k === 'stat') { if (yearOnly) S.statYear = ym.slice(0, 4); else S.statYm = ym; }
    else S.assetYm = ym;
    S.selDay = null;
    closeSheet(); window.scrollTo(0, 0); render();
  };
  const el = openSheet(yearOnly ? '연도 고르기' : '날짜 고르기', () => {
    if (yearOnly) {
      const ys = []; for (let y = lastY; y >= firstY; y--) ys.push(y);
      return `<div class="pgrid">${ys.map(y => `<button class="pcell ${y === py ? 'on' : ''}" data-act="pk" data-v="${y}-01">${y}년</button>`).join('')}</div>
        <button class="btn sub block" data-act="pk" data-v="${nowYm}" style="margin-top:12px">올해로</button>`;
    }
    return `<div class="row between" style="margin-bottom:12px">
        <button class="iconbtn" data-act="pky" data-v="-1" ${py <= firstY ? 'disabled' : ''}>◀</button>
        <div style="font-size:20px;font-weight:700">${py}년</div>
        <button class="iconbtn" data-act="pky" data-v="1" ${py >= lastY ? 'disabled' : ''}>▶</button></div>
      <div class="pgrid">${Array.from({ length: 12 }, (_, i) => { const ym = `${py}-${pad(i + 1)}`; return `<button class="pcell ${ym === cur ? 'on' : ''} ${has.has(ym) ? '' : 'dim'} ${ym === nowYm ? 'now' : ''}" data-act="pk" data-v="${ym}">${i + 1}월</button>`; }).join('')}</div>
      <div class="pgrid" style="grid-template-columns:repeat(4,1fr);margin-top:12px">${Array.from({ length: lastY - firstY + 1 }, (_, i) => lastY - i).map(y => `<button class="pcell sm ${y === py ? 'on2' : ''}" data-act="pkyy" data-v="${y}">${y}</button>`).join('')}</div>
      <button class="btn sub block" data-act="pk" data-v="${nowYm}" style="margin-top:12px">이번 달로</button>`;
  });
  const redraw = () => { el.querySelector('.sheetbody').innerHTML = el._draw(); };
  el._local = {
    pk: t => apply(t.dataset.v),
    pky: t => { py = Math.max(firstY, Math.min(lastY, py + +t.dataset.v)); redraw(); },
    pkyy: t => { py = +t.dataset.v; redraw(); },
  };
}

// ---------------- 자주 쓰는 내역 ----------------
function openFavMgr() {
  const el = openSheet('자주 쓰는 내역', () => {
    const l = S.cfg.favorites || [];
    return `<div class="card">${l.map((x, i) => `<div class="catrow row"><div class="grow"><div>${esc(x.m || x.c || '')}</div><div class="muted">${C.KIND[x.k]} · ${esc(x.c || '')} · ${esc(assetName(x.a))}${x.amt ? ' · ' + won(x.amt) : ''}</div></div><button class="iconbtn" data-act="fup" data-i="${i}">↑</button><button class="iconbtn" data-act="fdel" data-i="${i}">🗑</button></div>`).join('') || '<div class="empty">입력 화면에서 ⭐ 를 눌러 추가하세요</div>'}</div>`;
  });
  el._local = {
    fup: async t => { const i = +t.dataset.i; if (i <= 0) return; const l = S.cfg.favorites; [l[i - 1], l[i]] = [l[i], l[i - 1]]; await saveCfg(); el.querySelector('.sheetbody').innerHTML = el._draw(); },
    fdel: async t => { S.cfg.favorites.splice(+t.dataset.i, 1); await saveCfg(); el.querySelector('.sheetbody').innerHTML = el._draw(); },
  };
}

// ---------------- 가져오기 ----------------
let xlsxLoading;
function loadXLSX() {
  if (window.XLSX) return Promise.resolve(window.XLSX);
  if (!xlsxLoading) {
    xlsxLoading = new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = 'https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js';
      s.onload = () => res(window.XLSX);
      s.onerror = () => rej(new Error('엑셀 도구를 못 불러왔어요'));
      document.head.appendChild(s);
    });
  }
  return xlsxLoading;
}
async function readSheetRows(file) {
  const X = await loadXLSX();
  const buf = await file.arrayBuffer();
  const wb = X.read(buf, { type: 'array', cellDates: false });
  const ws = wb.Sheets[wb.SheetNames[0]];
  return X.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '' });
}

function openImport() {
  openSheet('가져오기', () => `
    <div class="card"><h3>통합 파일 (처음 한 번)</h3>
      <div class="muted" style="margin-bottom:10px">Claude가 만들어 드린 <b>cashbook_import.json</b> 파일이에요. 지금 앱에 있는 기록과 자산·분류를 <b>전부 지우고</b> 파일 내용으로 바꿔요.</div>
      <input type="file" id="f_json" accept=".json,application/json"></div>
    <div class="card"><h3>편한가계부 엑셀</h3>
      <div class="muted" style="margin-bottom:10px">편한가계부에서 '메일로 엑셀파일 내보내기' 한 파일이에요. 이미 있는 기록(같은 시각·금액·자산)은 건너뛰어요.</div>
      <input type="file" id="f_pyeon" accept=".xlsx,.xls"></div>
    <div class="card"><h3>카드사·은행 엑셀</h3>
      <div class="muted" style="margin-bottom:10px">카드사 홈페이지에서 받은 이용내역 파일이에요. 열을 직접 골라서 가져와요.</div>
      <input type="file" id="f_bank" accept=".xlsx,.xls,.csv,.html,.htm"></div>
    <div id="impmsg" class="progress-note"></div>`, el => {
    el.querySelector('#f_json').addEventListener('change', e => e.target.files[0] && importJSON(e.target.files[0], el));
    el.querySelector('#f_pyeon').addEventListener('change', e => e.target.files[0] && importPyeon(e.target.files[0], el));
    el.querySelector('#f_bank').addEventListener('change', e => e.target.files[0] && importBank(e.target.files[0]));
  });
}

async function importJSON(file, el) {
  const msg = el.querySelector('#impmsg');
  try {
    const d = JSON.parse(await file.text());
    if (d.format !== 'cashbook-import' && d.format !== 'cashbook-backup') throw new Error('가계부 파일 형식이 아니에요');
    const n = d.transactions.length;
    await ensureOld();
    if (!confirm(`기록 ${n.toLocaleString()}건, 자산 ${d.assets.length}개를 넣어요.\n지금 앱에 있는 기록 ${S.all.length.toLocaleString()}건은 지워져요. 진행할까요?`)) return;
    msg.textContent = '넣는 중…';
    const map = C.groupByMonth(d.transactions);
    for (const ym of S.months.keys()) if (!map.has(ym)) map.set(ym, []);
    const cfg = defaultCfg();
    cfg.assets = d.assets;
    cfg.categories = d.categories;
    if (d.format === 'cashbook-backup' && d.config) { const c = jclone(d.config); delete c.wseq; delete c.appVer; delete c.lastWrite; Object.assign(cfg, c); } // 카드 혜택·학습한 카드/가게까지 되살림
    else if (d.format === 'cashbook-backup') Object.assign(cfg, { favorites: d.favorites || [], budgets: d.budgets || [], statsExclude: d.statsExclude || [] });
    else Object.assign(cfg, { favorites: S.cfg.favorites || [], budgets: S.cfg.budgets || [], statsExclude: S.cfg.statsExclude || [] });
    S.cfg = cfg;
    await saveCfg();
    await writeMonthsBulk(map, (a, b) => { msg.textContent = `넣는 중… ${a}/${b}개월`; });
    msg.textContent = `완료! ${n.toLocaleString()}건을 넣었어요.`;
    toast('가져오기 완료');
  } catch (e) {
    console.error(e);
    msg.textContent = '실패: ' + e.message;
  }
}

function ensureAsset(name) {
  let a = S.cfg.assets.find(x => x.name === name);
  if (!a) { a = { id: 'a' + rid(6), name, type: C.guessAssetType(name), closed: false, order: S.cfg.assets.length }; S.cfg.assets.push(a); }
  return a.id;
}

async function importPyeon(file, el) {
  const msg = el.querySelector('#impmsg');
  try {
    msg.textContent = '읽는 중…';
    const rows = await readSheetRows(file);
    const parsed = C.parsePyeonRows(rows);
    const existing = new Set(S.all.map(C.dupKey));
    // 처음 가져올 때 잔액조정으로 바꾼 기록(같은 시각·금액·자산)도 중복으로 봄
    const adjKeys = new Set(S.all.filter(r => r.k === 'adj').map(r => `${r.t.slice(0, 16)}|${Math.abs(r.amt)}|${r.a}`));
    const newAssets = new Set(), newCats = { e: new Set(), i: new Set() };
    const add = [];
    let dup = 0;
    for (const p of parsed) {
      const known = S.cfg.assets.find(x => x.name === p.assetName);
      if (!known) newAssets.add(p.assetName);
      if (p.toName && !S.cfg.assets.find(x => x.name === p.toName)) newAssets.add(p.toName);
      if (p.c && !cats(p.k).includes(p.c)) newCats[p.k].add(p.c);
      add.push(p);
    }
    const preview = `${parsed.length.toLocaleString()}건을 읽었어요.` + (newAssets.size ? `\n새 자산: ${[...newAssets].join(', ')}` : '') + ((newCats.e.size + newCats.i.size) ? `\n새 분류: ${[...newCats.e, ...newCats.i].join(', ')}` : '');
    // 자산 id 연결 후 중복 검사
    const recs = [];
    const tmpAssets = JSON.parse(JSON.stringify(S.cfg.assets));
    const findId = name => (tmpAssets.find(x => x.name === name) || {}).id || null;
    for (const p of add) {
      const r = { id: rid(), t: p.t, k: p.k, amt: p.amt, a: findId(p.assetName) || ('?' + p.assetName), src: 'pyeon' };
      if (p.k === 't') r.to = findId(p.toName) || ('?' + p.toName);
      if (p.c) r.c = p.c;
      if (p.m) r.m = p.m;
      if (p.tags) r.tags = p.tags;
      if (p.x) r.x = p.x;
      if (!r.a.startsWith('?') && (existing.has(C.dupKey(r)) || adjKeys.has(`${r.t.slice(0, 16)}|${Math.abs(r.amt)}|${r.a}`))) { dup++; continue; }
      recs.push(r);
    }
    if (!recs.length) { msg.textContent = `${parsed.length.toLocaleString()}건 모두 이미 있는 기록이에요.`; return; }
    if (!confirm(`${preview}\n\n이미 있는 ${dup.toLocaleString()}건은 건너뛰고 ${recs.length.toLocaleString()}건을 추가할까요?`)) { msg.textContent = '취소했어요'; return; }
    for (const r of recs) {
      if (r.a.startsWith('?')) r.a = ensureAsset(r.a.slice(1));
      if (r.to && r.to.startsWith('?')) r.to = ensureAsset(r.to.slice(1));
    }
    for (const c of newCats.e) S.cfg.categories.expense.push(c);
    for (const c of newCats.i) S.cfg.categories.income.push(c);
    await saveCfg();
    await addRecords(recs, msg);
  } catch (e) {
    console.error(e);
    msg.textContent = '실패: ' + e.message;
  }
}

async function addRecords(recs, msg) {
  const changed = new Map();
  for (const r of recs) {
    const ym = r.t.slice(0, 7);
    if (!changed.has(ym)) changed.set(ym, [...(S.months.get(ym) || [])]);
    changed.get(ym).push(r);
  }
  for (const [ym, l] of changed) { l.sort((a, b) => (a.t < b.t ? -1 : 1)); S.months.set(ym, l); }
  rebuild(); render();
  await writeMonthsBulk(changed, (a, b) => { if (msg) msg.textContent = `저장 중… ${a}/${b}개월`; });
  if (msg) msg.textContent = `완료! ${recs.length.toLocaleString()}건을 추가했어요.`;
  toast(`${recs.length.toLocaleString()}건 추가했어요`);
}

async function importBank(file) {
  let rows;
  try {
    rows = await readSheetRows(file);
  } catch (e) { toast('파일을 못 읽었어요: ' + e.message); return; }
  rows = rows.filter(r => r.some(c => String(c).trim() !== ''));
  if (!rows.length) { toast('내용이 없어요'); return; }
  // 머리글 줄 추정
  let hr = rows.findIndex(r => r.some(c => /일자|날짜|이용일|거래일|승인일/.test(String(c))));
  if (hr < 0) hr = 0;
  const st = { hr, cd: -1, ca: -1, cm: -1, asset: '', cat: '', kind: 'e', skipNeg: false };
  const guess = () => {
    const h = rows[st.hr].map(c => String(c));
    st.cd = h.findIndex(c => /이용일|거래일|승인일|일자|날짜/.test(c));
    st.ca = h.findIndex(c => /이용금액|승인금액|결제금액|출금|금액/.test(c));
    st.cm = h.findIndex(c => /가맹점|이용처|내용|적요|사용처|거래처/.test(c));
  };
  guess();
  const el = openSheet('카드사·은행 엑셀', () => {
    const h = rows[st.hr] || [];
    const opts = sel => `<option value="-1">선택</option>` + h.map((c, i) => `<option value="${i}" ${sel === i ? 'selected' : ''}>${i + 1}열: ${esc(String(c).slice(0, 20))}</option>`).join('');
    const data = rows.slice(st.hr + 1);
    const recs = buildBankRecs(data, st);
    const existing = new Set(S.all.map(C.dupKeyDay));
    const dups = recs.filter(r => existing.has(C.dupKeyDay(r))).length;
    return `
      <div class="card">
        <div class="field"><label>머리글 줄</label><select id="b_hr">${rows.slice(0, 30).map((r, i) => `<option value="${i}" ${i === st.hr ? 'selected' : ''}>${i + 1}줄: ${esc(r.join(' | ').slice(0, 50))}</option>`).join('')}</select></div>
        <div class="grid2">
          <div class="field"><label>날짜 열</label><select id="b_cd">${opts(st.cd)}</select></div>
          <div class="field"><label>금액 열</label><select id="b_ca">${opts(st.ca)}</select></div>
        </div>
        <div class="field"><label>내용 열</label><select id="b_cm">${opts(st.cm)}</select></div>
        <div class="grid2">
          <div class="field"><label>자산</label><select id="b_as"><option value="">선택</option>${activeAssets().map(a => `<option value="${a.id}" ${st.asset === a.id ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</select></div>
          <div class="field"><label>구분</label><select id="b_k"><option value="e" ${st.kind === 'e' ? 'selected' : ''}>지출</option><option value="i" ${st.kind === 'i' ? 'selected' : ''}>수입</option></select></div>
        </div>
        <div class="field"><label>기본 분류 (내용이 같은 지난 기록이 있으면 그 분류를 써요)</label><select id="b_c"><option value="">선택</option>${cats(st.kind).map(c => `<option ${st.cat === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></div>
        <label class="row" style="margin-bottom:6px"><input id="b_neg" type="checkbox" style="width:auto" ${st.skipNeg ? 'checked' : ''}> 마이너스 금액(취소) 줄 빼기</label>
      </div>
      <div class="card"><div class="row between"><b>미리보기</b><span class="muted">${recs.length}건 · 같은 날·금액 기록 ${dups}건은 건너뜀</span></div>
        <div class="scrollx"><table class="preview"><tr><th>날짜</th><th>금액</th><th>내용</th><th>분류</th></tr>${recs.slice(0, 15).map(r => `<tr style="${existing.has(C.dupKeyDay(r)) ? 'opacity:.4' : ''}"><td>${r.t}</td><td class="num">${won(r.amt)}</td><td>${esc(r.m || '')}</td><td>${esc(r.c || '')}</td></tr>`).join('')}</table></div></div>
      <button class="btn block" data-act="bankgo" ${st.asset && st.cd >= 0 && st.ca >= 0 ? '' : 'disabled'}>${recs.length - dups}건 가져오기</button>`;
  }, el => {
    const bind = (id, k, num) => el.querySelector(id).addEventListener('change', e => {
      st[k] = num ? +e.target.value : e.target.value;
      if (k === 'hr') guess();
      redraw();
    });
    bind('#b_hr', 'hr', true); bind('#b_cd', 'cd', true); bind('#b_ca', 'ca', true); bind('#b_cm', 'cm', true);
    bind('#b_as', 'asset'); bind('#b_k', 'kind'); bind('#b_c', 'cat');
    el.querySelector('#b_neg').addEventListener('change', e => { st.skipNeg = e.target.checked; redraw(); });
  });
  const redraw = () => { const b = el.querySelector('.sheetbody'); b.innerHTML = el._draw(); el._mount(el); };
  el._local = {
    bankgo: async () => {
      const data = rows.slice(st.hr + 1);
      const existing = new Set(S.all.map(C.dupKeyDay));
      const recs = buildBankRecs(data, st).filter(r => !existing.has(C.dupKeyDay(r)));
      if (!recs.length) { toast('가져올 기록이 없어요'); return; }
      if (recs.some(r => !r.c)) { toast('기본 분류를 골라주세요'); return; }
      closeSheet();
      await addRecords(recs, null);
    },
  };
}
function buildBankRecs(data, st) {
  const out = [];
  if (st.cd < 0 || st.ca < 0) return out;
  for (const row of data) {
    const t = C.parseDateCell(row[st.cd]);
    let amt = C.parseAmountCell(row[st.ca]);
    if (!t || !Number.isFinite(amt) || amt === 0) continue;
    if (st.skipNeg && amt < 0) continue;
    const m = st.cm >= 0 ? String(row[st.cm] ?? '').trim() : '';
    const hit = m ? S.memoIdx.get(m) : null;
    const c = (hit && hit.k === st.kind && hit.c) || st.cat || '';
    out.push({ id: rid(), t: t.length === 10 ? `${t} 00:00` : t, k: st.kind, amt, a: st.asset, c, m, src: 'bank' });
  }
  return out;
}

// ---------------- 내보내기 ----------------
function download(name, text, type) {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
function openExport() {
  openSheet('내보내기 / 백업', () => {
    const lb = (S.meta || {}).lastBackup;
    return `
    <div class="card"><h3>전체 백업 (JSON)</h3><div class="muted" style="margin-bottom:10px">기록·자산·분류·예산·카드 혜택과 설정까지 전부 들어가요. 더보기 → 가져오기에서 이 파일로 되살릴 수 있어요.</div><button class="btn block" data-act="exjson">백업 파일 받기</button></div>
    <div class="card"><h3>엑셀용 (CSV)</h3><div class="muted" style="margin-bottom:10px">엑셀이나 구글 시트에서 열 수 있어요.</div><button class="btn sub block" data-act="excsv">CSV 받기</button></div>
    <div class="card"><h3>구글 드라이브 자동 백업</h3>
      <div class="muted" style="margin-bottom:8px">${lb ? `마지막 자동 백업: <b style="color:var(--text)">${new Date(lb.at).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</b> · ${Number(lb.n || 0).toLocaleString()}건` : '아직 설정 안 됨'}</div>
      <div class="muted" style="font-size:13px;line-height:1.6">매주 일요일 새벽 4시에 구글 드라이브 '가계부 백업' 폴더에 백업 파일을 저장해요. 최근 8개만 남겨요. 처음 한 번만 PC에서 설정하면 돼요.<br>
      1. <b>script.google.com</b>에서 '새 프로젝트'를 만들어요.<br>
      2. 왼쪽 톱니바퀴(프로젝트 설정)에서 <b>'편집기에서 appsscript.json 매니페스트 파일 표시'</b>를 켜요.<br>
      3. 편집기의 <b>appsscript.json</b> 내용을 지우고 아래 '설정 파일 복사'로 붙여넣어요.<br>
      4. <b>Code.gs</b> 내용을 지우고 '스크립트 복사'로 붙여넣은 뒤 저장해요.<br>
      5. 위쪽 함수 목록에서 <b>setup</b>을 고르고 '실행'을 눌러요. 권한을 물으면 내 계정을 고르고 '고급 → 이동 → 허용'을 눌러요.<br>
      끝나면 바로 첫 백업이 만들어지고 위에 날짜가 떠요.</div>
      <div class="row" style="gap:8px;margin-top:10px"><button class="btn sub grow" data-act="gascopy" data-v="manifest">설정 파일 복사</button><button class="btn grow" data-act="gascopy" data-v="code">스크립트 복사</button></div>
    </div>`;
  });
}
function gasManifest() {
  return JSON.stringify({ timeZone: 'Asia/Seoul', runtimeVersion: 'V8', exceptionLogging: 'STACKDRIVER', oauthScopes: ['https://www.googleapis.com/auth/datastore', 'https://www.googleapis.com/auth/drive', 'https://www.googleapis.com/auth/script.external_request', 'https://www.googleapis.com/auth/script.scriptapp'] }, null, 2);
}
function gasCode() {
  return `// 가계부 자동 백업: 매주 구글 드라이브 '가계부 백업' 폴더에 저장 (최근 8개 보관)
// setup을 한 번 실행하면 매주 일요일 새벽 4시에 backup이 자동으로 돌아요.
const PROJECT = '${firebaseConfig.projectId}';
const UID = '${S.user.uid}';
const FOLDER = '가계부 백업';
const KEEP = 8;

function setup() {
  ScriptApp.getProjectTriggers().forEach(t => { if (t.getHandlerFunction() === 'backup') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('backup').timeBased().onWeekDay(ScriptApp.WeekDay.SUNDAY).atHour(4).create();
  backup();
}

function backup() {
  const base = 'https://firestore.googleapis.com/v1/projects/' + PROJECT + '/databases/(default)/documents/users/' + UID;
  const headers = { Authorization: 'Bearer ' + ScriptApp.getOAuthToken(), 'X-Goog-User-Project': PROJECT };
  const call = (url, opt) => {
    const r = UrlFetchApp.fetch(url, Object.assign({ headers: headers, muteHttpExceptions: true }, opt || {}));
    if (r.getResponseCode() !== 200) throw new Error(r.getResponseCode() + ' ' + r.getContentText().slice(0, 500));
    return JSON.parse(r.getContentText());
  };
  const cfg = val({ mapValue: { fields: call(base + '/config/main').fields || {} } });
  let tx = [], token = '';
  do {
    const j = call(base + '/months?pageSize=100' + (token ? '&pageToken=' + encodeURIComponent(token) : ''));
    (j.documents || []).forEach(d => { const m = val({ mapValue: { fields: d.fields || {} } }); tx = tx.concat(m.tx || []); });
    token = j.nextPageToken || '';
  } while (token);
  tx.sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0));
  const today = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd');
  delete cfg.wseq; delete cfg.appVer; delete cfg.lastWrite;
  const data = { format: 'cashbook-backup', version: 2, createdAt: today, assets: cfg.assets || [], categories: cfg.categories || {}, favorites: cfg.favorites || [], budgets: cfg.budgets || [], statsExclude: cfg.statsExclude || [], config: cfg, transactions: tx };
  const folder = getFolder();
  const name = '가계부 백업 ' + today + '.json';
  const same = folder.getFilesByName(name); while (same.hasNext()) same.next().setTrashed(true);
  folder.createFile(name, JSON.stringify(data), 'application/json');
  const files = []; const it = folder.getFiles();
  while (it.hasNext()) { const f = it.next(); if (/^가계부 백업 .*\\.json$/.test(f.getName())) files.push(f); }
  files.sort((a, b) => b.getDateCreated() - a.getDateCreated());
  files.slice(KEEP).forEach(f => f.setTrashed(true));
  // 앱에 마지막 백업 시각 표시
  call(base + '/config/meta?updateMask.fieldPaths=lastBackup', { method: 'patch', contentType: 'application/json', payload: JSON.stringify({ fields: { lastBackup: { mapValue: { fields: { at: { stringValue: new Date().toISOString() }, n: { integerValue: String(tx.length) }, file: { stringValue: name } } } } } }) });
  Logger.log('백업 완료: ' + name + ' (' + tx.length + '건)');
}

function val(v) {
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('nullValue' in v) return null;
  if ('timestampValue' in v) return v.timestampValue;
  if ('mapValue' in v) { const o = {}; const f = v.mapValue.fields || {}; Object.keys(f).forEach(k => { o[k] = val(f[k]); }); return o; }
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(val);
  return null;
}

function getFolder() {
  const it = DriveApp.getFoldersByName(FOLDER);
  return it.hasNext() ? it.next() : DriveApp.createFolder(FOLDER);
}
`;
}
async function exportJSON() {
  await ensureOld();
  const config = jclone(S.cfg); delete config.wseq; delete config.appVer; delete config.lastWrite;
  const d = { format: 'cashbook-backup', version: 2, createdAt: C.todayStr(), assets: S.cfg.assets, categories: S.cfg.categories, favorites: S.cfg.favorites, budgets: S.cfg.budgets, statsExclude: S.cfg.statsExclude, config, transactions: [...S.all].reverse() };
  download(`가계부 백업 ${C.todayStr()}.json`, JSON.stringify(d), 'application/json');
}
async function exportCSV() {
  await ensureOld();
  download(`가계부 ${C.todayStr()}.csv`, C.toCSV([...S.all].reverse(), assetName), 'text/csv;charset=utf-8');
}

// ---------------- 시트 (팝업) ----------------
function openSheet(title, draw, mount, opts = {}) {
  const bg = document.createElement('div');
  bg.className = 'sheetbg';
  if (opts.noTabs) bg.classList.add('notabs');
  bg.innerHTML = `<div class="sheet ${opts.full ? 'full' : ''}" role="dialog"><div class="sheethead">${opts.full ? '<button class="iconbtn" data-act="close">‹</button>' : ''}<h2>${esc(title)}</h2>${opts.full ? (opts.headExtra || '<span class="iconbtn" aria-hidden="true"></span>') : (opts.headExtra || '')}${opts.full ? '' : '<button class="iconbtn" data-act="close">✕</button>'}</div><div class="sheetbody">${draw()}</div></div>`;
  bg._draw = draw;
  bg._mount = mount;
  bg._refresh = null;
  bg.addEventListener('click', e => { if (e.target === bg) closeSheet(); });
  sheets.appendChild(bg);
  document.body.style.overflow = 'hidden';
  syncTabs();
  history.pushState({ sheet: sheets.children.length }, '');
  mount && mount(bg);
  return bg;
}
function closeSheet(fromPop) {
  const last = sheets.lastElementChild;
  if (!last) return;
  last.remove();
  if (!sheets.children.length) document.body.style.overflow = '';
  syncTabs();
  if (!fromPop) { S._skipPop = (S._skipPop || 0) + 1; history.back(); }
}
window.addEventListener('popstate', () => {
  if (S._skipPop) { S._skipPop--; return; }
  if (sheets.children.length) closeSheet(true);
});
// 입력 화면이 열려 있을 때만 하단 탭을 숨김 (편한가계부처럼)
function syncTabs() {
  document.body.classList.toggle('tabs-hidden', !!sheets.querySelector('.sheetbg.notabs'));
}
// 데이터가 바뀌면 다시 그려야 하는 시트 표시
function live(el) { el._refresh = el._draw; return el; }

// ---------------- 클릭 처리 ----------------
document.addEventListener('click', async e => {
  const t = e.target.closest('[data-act]');
  if (!t) return;
  const act = t.dataset.act;
  const sheet = t.closest('.sheetbg');
  if (sheet && sheet._local && sheet._local[act]) { e.preventDefault(); await sheet._local[act](t); return; }
  switch (act) {
    case 'login': doLogin(); break;
    case 'logout': if (confirm('로그아웃할까요?')) { await signOut(auth); } break;
    case 'close': closeSheet(); break;
    case 'tab': while (sheets.children.length) closeSheet(); S.tab = t.dataset.v; window.scrollTo(0, 0); render(); break;
    case 'new': openEntry(null); break;
    case 'edit': { const r = S.all.find(x => x.id === t.dataset.id); if (r) openEntry(r); break; }
    case 'ym': S.ym = C.addMonths(S.ym, +t.dataset.v); S.selDay = null; render(); break;
    case 'listmode': S.listMode = t.dataset.v; render(); break;
    case 'flow': S.flow = t.dataset.v; S._keepScroll = true; render(); break;
    case 'selday': S.selDay = S.selDay === t.dataset.v ? null : t.dataset.v; S._keepScroll = true; render(); break;
    case 'review': openReview(); break;
    case 'monthreport': S.mrSeen = true; openMonthReport(); break;
    case 'recurring': openRecurring(); break;
    case 'bsnav': S.benOff = Math.min(0, (S.benOff || 0) + Number(t.dataset.v)); render(); break;
    case 'oldretry': oldRetry = 0; loadOld(); render(); break;
    case 'search': openSearch(); if (!S.oldLoaded) ensureOld(); break;
    case 'filter': openFilter(); break;
    case 'unfilter': S.filter[t.dataset.k] = S.filter[t.dataset.k].filter(x => x !== t.dataset.v); render(); break;
    case 'clearfilter': S.filter = { a: [], c: [], k: [] }; render(); break;
    case 'yr': S.ym = `${+S.ym.slice(0, 4) + +t.dataset.v}${S.ym.slice(4)}`; render(); break;
    case 'openmonth': S.openMonth = S.openMonth === t.dataset.v ? null : t.dataset.v; S._keepScroll = true; render(); break;
    case 'weekgo': S.ym = t.dataset.v.slice(0, 7); S.listMode = 'day'; render(); break;
    case 'stattab': S.statTab = t.dataset.v; render(); break;
    case 'statcopy': openStatCopy(); break;
    case 'memosort': S.memoSort = t.dataset.v; S._keepScroll = true; render(); break;
    case 'memodetail': openMemoDetail(t.dataset.v); break;
    case 'gobudget': S.tab = 'stats'; S.statTab = 'budget'; S.statMode = 'month'; while (sheets.children.length) closeSheet(); window.scrollTo(0, 0); render(); break;
    case 'aym': S.assetYm = C.addMonths(S.assetYm || C.todayStr().slice(0, 7), +t.dataset.v); render(); break;
    case 'assetmode': S.cfg.assetMode = t.dataset.v; S.assetYm = null; render(); saveCfg().catch(console.error); break;
    case 'qpaste': quickPaste(); break;
    case 'favpick': openFavPick(); break;
    case 'statmode': S.statMode = t.dataset.v; render(); break;
    case 'statkind': S.statKind = t.dataset.v; S._keepScroll = true; render(); break;
    case 'statnav':
      if (S.statMode === 'month') S.statYm = C.addMonths(S.statYm, +t.dataset.v);
      else S.statYear = String(+S.statYear + +t.dataset.v);
      render(); break;
    case 'catdetail': openCatDetail(t.dataset.v); break;
    case 'asset': openAsset(t.dataset.id); break;
    case 'adjust': openAdjust(t.dataset.id); break;
    case 'adjustsave': await doAdjust(t.dataset.id); break;
    case 'assetmgr': live(openAssetMgrWrap()); break;
    case 'assetedit': openAssetEdit(t.dataset.id); break;
    case 'filterasset': S.filter = { a: [t.dataset.id], c: [], k: [] }; S.tab = 'list'; if (S.listMode === 'sum') S.listMode = 'day'; while (sheets.children.length) closeSheet(); render(); break;
    case 'cardset': openCardSettings(t.dataset.id); break;
    case 'carddetail': openCardDetail(t.dataset.id, t.dataset.pv); break;
    case 'carddiscount': openCardDiscount(t.dataset.id); break;
    case 'presetall': await presetAll(); break;
    case 'hardreload': hardReload(); break;
    case 'cardpay': openCardPay(t.dataset.id); break;
    case 'budget': openBudget(); break;
    case 'budedit': openBudgetEdit(t.dataset.id); break;
    case 'catmgr': openCatMgr(); break;
    case 'cardimp': openCardImport(''); break;
    case 'favmgr': openFavMgr(); break;
    case 'replace': openReplace(); break;
    case 'pick': openPicker(t.dataset.k, !!t.dataset.y); break;
    case 'import': openImport(); break;
    case 'export': openExport(); break;
    case 'exjson': exportJSON(); break;
    case 'excsv': exportCSV(); break;
    case 'gascopy': { const ok = await copyText(t.dataset.v === 'manifest' ? gasManifest() : gasCode()); toast(ok ? (t.dataset.v === 'manifest' ? '설정 파일을 복사했어요' : '스크립트를 복사했어요') : '복사하지 못했어요'); break; }
    default: break;
  }
});

document.addEventListener('keydown', e => {
  if (e.key === 'Enter' && e.target.id === 'qtext' && !e.isComposing) {
    e.preventDefault();
    const v = e.target.value; e.target.value = ''; e.target.blur();
    quickSubmit(v);
  }
});
document.addEventListener('change', async e => {
  if (e.target.id === 'starttab') { S.cfg.startTab = e.target.value; await saveCfg(); toast('저장했어요'); }
  if (e.target.id === 'showtime') { S.cfg.showTime = !!e.target.value; await saveCfg(); render(); toast('저장했어요'); }
});

// live 시트 래퍼: 마지막에 연 시트를 반환
function lastSheet() { return sheets.lastElementChild; }
function openAssetMgrWrap() { openAssetMgr(); return lastSheet(); }
function openCardDetailWrap(id) { openCardDetail(id); return lastSheet(); }

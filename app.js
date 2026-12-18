import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-app.js';
import { getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect, getRedirectResult, onAuthStateChanged, signOut } from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js';
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager,
  collection, doc, onSnapshot, setDoc, deleteDoc, writeBatch,
} from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js';
import * as C from './core.js?v=2';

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
  filter: { a: null, c: null },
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
const monthRef = ym => doc(db, `${userPath()}/months/${ym}`);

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
function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2200);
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
  S.bal = C.computeBalances(arr, S.cfg.assets);
  S.memoIdx = C.buildMemoIndex(arr.slice(0, 5000));
}

async function saveCfg() {
  await setDoc(cfgRef(), S.cfg);
}

// 거래 저장/삭제 (월 문서 단위)
async function writeMonth(ym, list) {
  if (list.length) await setDoc(monthRef(ym), { tx: list });
  else await deleteDoc(monthRef(ym));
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

getRedirectResult(auth).catch(e => renderLogin('로그인 실패: ' + (e.code || e.message)));

onAuthStateChanged(auth, user => {
  S.unsub.forEach(f => f());
  S.unsub = [];
  S.user = user;
  if (!user) { renderLogin(); return; }
  S.cfgLoaded = false; S.monthsLoaded = false; S.months = new Map();
  app.innerHTML = '<div class="login"><div class="muted">불러오는 중…</div></div>';
  S.unsub.push(onSnapshot(cfgRef(), snap => {
    if (snap.exists()) {
      S.cfg = Object.assign(defaultCfg(), snap.data());
    } else if (snap.metadata.fromCache) {
      return; // 서버 응답을 기다림 (새 기기에서 기존 설정을 덮어쓰지 않도록)
    } else if (!S.cfgLoaded) {
      S.cfg = defaultCfg();
      saveCfg().catch(console.error);
    }
    S.cfgLoaded = true;
    if (S.monthsLoaded) { rebuild(); render(); }
  }, err => renderLogin('데이터를 못 불러왔어요: ' + err.message)));
  S.unsub.push(onSnapshot(collection(db, `${userPath()}/months`), snap => {
    for (const ch of snap.docChanges()) {
      if (ch.type === 'removed') S.months.delete(ch.doc.id);
      else S.months.set(ch.doc.id, ch.doc.data().tx || []);
    }
    if (snap.metadata.fromCache && snap.empty && !S.monthsLoaded) return;
    S.monthsLoaded = true;
    if (S.cfgLoaded) { rebuild(); render(); }
  }, err => renderLogin('데이터를 못 불러왔어요: ' + err.message)));
});

// ---------------- 화면 틀 ----------------
const TABS = [['list', '📒', '내역'], ['stats', '📊', '통계'], ['assets', '🏦', '자산'], ['cards', '💳', '카드'], ['more', '⋯', '더보기']];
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
}

function render() {
  if (!S.user || !S.cfgLoaded || !S.monthsLoaded) return;
  ensureChrome();
  const y = window.scrollY;
  const f = { list: viewList, stats: viewStats, assets: viewAssets, cards: viewCards, more: viewMore }[S.tab];
  app.innerHTML = f();
  if (S._keepScroll) window.scrollTo(0, y);
  S._keepScroll = false;
  refreshSheets();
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
  const hm = r.t.length > 10 ? r.t.slice(11, 16) : '';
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

// ---------------- 내역 ----------------
function viewList() {
  const [from, to] = monthRange(S.ym);
  const ex = S.cfg.statsExclude;
  let list = S.all.filter(r => r.t.slice(0, 7) === S.ym);
  if (S.filter.a) list = list.filter(r => r.a === S.filter.a || r.to === S.filter.a);
  if (S.filter.c) list = list.filter(r => r.c === S.filter.c);
  const sum = C.sumPeriod(list, from, to, ex);
  const flowOn = S.flow === 'cash' && !S.filter.a && !S.filter.c;
  const cf = flowOn ? C.cashFlow(list, S.cfg.assets, from, to, ex) : null;
  const fl = [];
  if (S.filter.a) fl.push(`<button class="chip on" data-act="clearfilter" data-v="a">${esc(assetName(S.filter.a))} ✕</button>`);
  if (S.filter.c) fl.push(`<button class="chip on" data-act="clearfilter" data-v="c">${esc(S.filter.c)} ✕</button>`);
  let body;
  if (S.listMode === 'cal') {
    body = calendar(list) + (S.selDay ? dayBlocks(list.filter(r => r.t.startsWith(S.selDay)), ex) : '<div class="muted" style="text-align:center;padding:10px">날짜를 누르면 그날 내역이 보여요</div>');
  } else body = dayBlocks(list, ex);
  return `
  <div class="top">
    <div class="monthnav"><button class="iconbtn" data-act="ym" data-v="-1">◀</button><div class="lbl">${ymLabel(S.ym)}</div><button class="iconbtn" data-act="ym" data-v="1">▶</button></div>
    <button class="iconbtn" data-act="search" title="검색">🔍</button>
    <button class="iconbtn" data-act="filter" title="필터">☰</button>
  </div>
  <div class="wrap">
    <div class="card">
      ${S.filter.a || S.filter.c ? '' : `<div class="row between" style="margin-bottom:8px"><span class="muted">${flowOn ? '통장에서 실제로 나간 돈 기준' : '카드를 쓴 날 기준'}</span><div class="seg"><button class="${!flowOn ? 'on' : ''}" data-act="flow" data-v="use">쓴 날</button><button class="${flowOn ? 'on' : ''}" data-act="flow" data-v="cash">통장</button></div></div>`}
      ${flowOn ? `<div class="summary">
        <div><div class="k">수입</div><div class="v num inc">${won(cf.inc)}</div></div>
        <div><div class="k">나간 돈</div><div class="v num exp">${won(cf.out)}</div></div>
        <div><div class="k">남은 돈</div><div class="v num">${won(cf.net)}</div></div>
      </div>
      <div class="progress-note">나간 돈 = 카드값 결제 ${won(cf.cardPay)} + 카드 말고 쓴 돈 ${won(cf.spend)}</div>` : `<div class="summary">
        <div><div class="k">수입</div><div class="v num inc">${won(sum.inc)}</div></div>
        <div><div class="k">지출</div><div class="v num exp">${won(sum.exp)}</div></div>
        <div><div class="k">합계</div><div class="v num">${won(sum.net)}</div></div>
      </div>`}
    </div>
    ${flowOn ? billsCard(true) : ''}
    <div class="row between" style="margin:2px 2px 10px">
      <div class="seg"><button class="${S.listMode === 'day' ? 'on' : ''}" data-act="listmode" data-v="day">일별</button><button class="${S.listMode === 'cal' ? 'on' : ''}" data-act="listmode" data-v="cal">달력</button></div>
      <div class="chips">${fl.join('')}</div>
    </div>
    ${body}
  </div>`;
}

const shortWon = n => (Math.abs(n) >= 1000000 ? `${Math.round(n / 10000).toLocaleString('ko-KR')}만` : won(n));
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
  let h = '<div class="card"><div class="cal">' + C.DOW.map(d => `<div class="h">${d}</div>`).join('');
  for (let i = 0; i < first; i++) h += '<div class="c out"></div>';
  for (let d = 1; d <= n; d++) {
    const ds = `${S.ym}-${pad(d)}`;
    const o = per.get(d);
    h += `<div class="c ${ds === today ? 'today' : ''} ${ds === S.selDay ? 'sel' : ''}" data-act="selday" data-v="${ds}"><div class="d">${d}</div>${o && o.i ? `<div class="i num">${shortWon(o.i)}</div>` : ''}${o && o.e ? `<div class="e num">${shortWon(o.e)}</div>` : ''}</div>`;
  }
  return h + '</div></div>';
}

// ---------------- 통계 ----------------
function viewStats() {
  const ex = S.cfg.statsExclude;
  let from, to, label;
  if (S.statMode === 'month') { [from, to] = monthRange(S.statYm); label = ymLabel(S.statYm); }
  else { from = `${S.statYear}-01-01`; to = `${S.statYear}-12-31`; label = `${S.statYear}년`; }
  const kind = S.statKind;
  const bc = C.byCategory(S.all, from, to, kind, ex);
  const rows = bc.rows.map(([c, v]) => {
    const p = bc.total ? v / bc.total * 100 : 0;
    return `<div class="catrow" data-act="catdetail" data-v="${esc(c)}">
      <div class="row between"><div class="row"><span class="dot" style="width:12px;height:12px;background:${C.catColor(c)}"></span><span>${esc(c)}</span><span class="muted">${p.toFixed(1)}%</span></div><div class="num">${won(v)}</div></div>
      <div class="bar" style="margin-top:6px"><i style="width:${p}%;background:${C.catColor(c)}"></i></div></div>`;
  }).join('');
  // 추이 그래프: 월 모드면 최근 12개월, 연 모드면 연도별
  let series = [];
  if (S.statMode === 'month') {
    for (let i = 11; i >= 0; i--) {
      const ym = C.addMonths(S.statYm, -i);
      const [f, t] = monthRange(ym);
      const s = C.sumPeriod(S.all, f, t, ex);
      series.push({ label: String(+ym.slice(5)), e: s.exp, i: s.inc, key: ym });
    }
  } else {
    const years = [...new Set(S.all.map(r => r.t.slice(0, 4)))].sort();
    for (const yv of years) {
      const s = C.sumPeriod(S.all, `${yv}-01-01`, `${yv}-12-31`, ex);
      series.push({ label: yv.slice(2), e: s.exp, i: s.inc, key: yv });
    }
  }
  const sum = C.sumPeriod(S.all, from, to, ex);
  const nav = S.statMode === 'month'
    ? `<button class="iconbtn" data-act="statnav" data-v="-1">◀</button><div class="lbl">${label}</div><button class="iconbtn" data-act="statnav" data-v="1">▶</button>`
    : `<button class="iconbtn" data-act="statnav" data-v="-1">◀</button><div class="lbl">${label}</div><button class="iconbtn" data-act="statnav" data-v="1">▶</button>`;
  return `
  <div class="top"><div class="monthnav">${nav}</div>
    <div class="seg"><button class="${S.statMode === 'month' ? 'on' : ''}" data-act="statmode" data-v="month">월</button><button class="${S.statMode === 'year' ? 'on' : ''}" data-act="statmode" data-v="year">연</button></div>
  </div>
  <div class="wrap">
    <div class="card"><div class="summary">
      <div><div class="k">수입</div><div class="v num inc">${won(sum.inc)}</div></div>
      <div><div class="k">지출</div><div class="v num exp">${won(sum.exp)}</div></div>
      <div><div class="k">합계</div><div class="v num">${won(sum.net)}</div></div>
    </div></div>
    <div class="card">
      <div class="row between"><h3 style="margin:0">${S.statMode === 'month' ? '최근 12개월' : '연도별'} 추이</h3>
      <div class="legend"><span><i style="background:var(--exp)"></i>지출</span><span><i style="background:var(--inc)"></i>수입</span></div></div>
      ${barChart(series)}
    </div>
    <div class="card">
      <div class="row between" style="margin-bottom:6px"><h3 style="margin:0">분류별</h3>
        <div class="seg"><button class="${kind === 'e' ? 'on' : ''}" data-act="statkind" data-v="e">지출</button><button class="${kind === 'i' ? 'on' : ''}" data-act="statkind" data-v="i">수입</button></div></div>
      ${rows || '<div class="empty">기록이 없어요</div>'}
      ${ex.length ? `<div class="progress-note">통계 제외 분류: ${ex.map(esc).join(', ')}</div>` : ''}
    </div>
  </div>`;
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

// ---------------- 자산 ----------------
function displayBal(a) {
  const b = S.bal.get(a.id) || 0;
  return b;
}
function checkUsage(a) {
  const [f, t] = monthRange(C.todayStr().slice(0, 7));
  return S.all.filter(r => r.a === a.id && r.k === 'e' && r.t.slice(0, 10) >= f && r.t.slice(0, 10) <= t).reduce((s, r) => s + r.amt, 0);
}
function viewAssets() {
  const groups = new Map(C.ASSET_TYPES.map(([k]) => [k, []]));
  const closed = [];
  for (const a of sortedAssets()) (a.closed ? closed : (groups.get(a.type) || groups.get('etc'))).push(a);
  let net = 0, plus = 0, minus = 0;
  for (const a of S.cfg.assets) {
    if (a.closed || (a.type === 'check' && a.linked)) continue;
    const b = displayBal(a);
    net += b; if (b >= 0) plus += b; else minus += b;
  }
  const rowOf = a => {
    const b = displayBal(a);
    let right, sub = C.typeName(a.type);
    if (a.type === 'credit') { right = `<span class="num ${b < 0 ? 'exp' : ''}">${won(-b)}</span>`; sub = '결제 예정(미결제) 금액'; }
    else if (a.type === 'check' && a.linked) { right = `<span class="num">${won(checkUsage(a))}</span>`; sub = `이번 달 사용 · ${esc(assetName(a.linked))}에서 출금`; }
    else right = `<span class="num ${b < 0 ? 'exp' : ''}">${won(b)}</span>`;
    return `<div class="item" data-act="asset" data-id="${a.id}"><div class="dot" style="background:${C.catColor(a.type + a.name)}">${esc(a.name.slice(0, 1))}</div><div class="grow"><div class="t1">${esc(a.name)}</div><div class="t2">${sub}</div></div><div class="amt">${right}</div></div>`;
  };
  let h = '';
  for (const [k, list] of groups) {
    if (!list.length) continue;
    h += `<div class="day"><div class="dayhead"><span>${C.typeName(k)}</span></div>${list.map(rowOf).join('')}</div>`;
  }
  if (closed.length) {
    h += `<details class="day"><summary class="dayhead" style="cursor:pointer">해지·숨김 (${closed.length})</summary>${closed.map(rowOf).join('')}</details>`;
  }
  return `
  <div class="top"><h1>자산</h1><button class="btn sm sub" data-act="assetmgr">관리</button></div>
  <div class="wrap">
    <div class="card"><div class="summary">
      <div><div class="k">자산</div><div class="v num inc">${won(plus)}</div></div>
      <div><div class="k">부채</div><div class="v num exp">${won(-minus)}</div></div>
      <div><div class="k">순자산</div><div class="v num">${won(net)}</div></div>
    </div>
    <div class="progress-note">해지·숨김 자산은 합계에서 빠져요. 옛날 앱에서 가져온 기록은 시작 잔액이 없어서, 자산을 눌러 <b>현재 잔액 맞추기</b>를 한 번씩 해주세요.</div></div>
    ${billsCard(false)}
    ${h}
  </div>`;
}

function openAsset(id) {
  const a = S.amap.get(id);
  if (!a) return;
  openSheet(a.name, () => {
    const b = displayBal(a);
    const list = S.all.filter(r => r.a === id || r.to === id);
    const shown = list.slice(0, 300);
    let top;
    if (a.type === 'credit') top = `<div class="muted">결제 예정(미결제) 금액</div><div style="font-size:24px;font-weight:700" class="num">${won(-b)}원</div>`;
    else if (a.type === 'check' && a.linked) top = `<div class="muted">이번 달 사용 금액 · ${esc(assetName(a.linked))}에서 출금</div><div style="font-size:24px;font-weight:700" class="num">${won(checkUsage(a))}원</div>`;
    else top = `<div class="muted">잔액</div><div style="font-size:24px;font-weight:700" class="num">${won(b)}원</div>`;
    return `<div class="card">${top}
      <div class="row" style="margin-top:10px;gap:6px;flex-wrap:wrap">
        ${a.type === 'check' && a.linked ? '' : `<button class="btn sm" data-act="adjust" data-id="${id}">현재 잔액 맞추기</button>`}
        <button class="btn sm sub" data-act="assetedit" data-id="${id}">자산 설정</button>
        <button class="btn sm sub" data-act="filterasset" data-id="${id}">내역에서 보기</button>
      </div></div>
      <div class="muted" style="margin:4px 4px 8px">전체 ${list.length}건${list.length > 300 ? ' · 최근 300건만 표시' : ''}</div>
      ${shown.map(r => `<div class="day" style="margin-bottom:4px">${txRow(r, { showDate: true })}</div>`).join('') || '<div class="empty">기록이 없어요</div>'}`;
  });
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
  const perfCur = C.cardPerformance(S.all, a.id, cur).total;
  const perfPrev = C.cardPerformance(S.all, a.id, prev).total;
  const perfPrev2 = C.cardPerformance(S.all, a.id, prev2).total;
  const benCur = C.calcBenefits(S.all, a, cur, perfPrev);
  const benPrev = C.calcBenefits(S.all, a, prev, perfPrev2);
  return { cs, cur, prev, perfCur, perfPrev, benCur, benPrev };
}
const fmtP = p => `${+p[0].slice(5, 7)}/${+p[0].slice(8)} ~ ${+p[1].slice(5, 7)}/${+p[1].slice(8)}`;

function viewCards() {
  const cards = activeAssets().filter(a => a.type === 'credit' || a.type === 'check');
  const blocks = cards.map(a => {
    const i = cardInfo(a);
    const goals = (i.cs.goals || []).map(Number).filter(Boolean).sort((x, y) => x - y);
    const goal = goals.find(g => g > i.perfCur) || goals[goals.length - 1] || 0;
    const pct = goal ? Math.min(100, i.perfCur / goal * 100) : 0;
    const reached = goals.filter(g => i.perfCur >= g).length;
    const bills = a.type === 'credit' ? C.cardBills(S.all, a) : null;
    return `<div class="card">
      <div class="row between"><div class="row"><b>${esc(a.name)}</b><span class="muted">${C.typeName(a.type)}</span></div><button class="link" data-act="cardset" data-id="${a.id}">설정</button></div>
      <div class="row between" style="margin-top:10px"><span class="muted">이번 실적 (${fmtP(i.cur)})</span><span class="num"><b>${won(i.perfCur)}</b>${goal ? ` / ${won(goal)}` : ''}</span></div>
      ${goal ? `<div class="bar" style="margin-top:6px"><i style="width:${pct}%;background:${i.perfCur >= goal ? 'var(--ok)' : 'var(--accent)'}"></i></div>
        <div class="muted" style="margin-top:4px">${i.perfCur >= goal ? '실적 달성 ✓' : `${won(goal - i.perfCur)}원 더 쓰면 ${reached + 1}구간 달성`}</div>` : '<div class="muted" style="margin-top:4px">실적 기준을 설정하면 진행률이 보여요</div>'}
      <div class="row between" style="margin-top:8px"><span class="muted">지난 실적 (${fmtP(i.prev)})</span><span class="num">${won(i.perfPrev)}</span></div>
      ${(i.cs.benefits || []).length ? `<div class="row between" style="margin-top:8px"><span class="muted">예상 할인 · 이번 / 지난</span><span class="num"><b>${won(i.benCur.total)}</b> / ${won(i.benPrev.total)}</span></div>` : ''}
      ${bills && bills.pending ? `<div class="row between" style="margin-top:8px"><span class="muted">결제 대기 (${mdLabel(bills.pending.payDate)}) · ${periodLabel(bills.pending.period)}</span><span class="num exp">${won(bills.pending.amt)}</span></div>` : ''}
      ${bills ? `<div class="row between" style="margin-top:8px"><span class="muted">다음 결제 (${mdLabel(bills.current.payDate)}) · ${periodLabel(bills.current.period)} 쓰는 중</span><span class="num exp">${won(bills.current.amt)}</span></div>` : (a.type === 'credit' ? '<div class="muted" style="margin-top:8px">결제일을 설정하면 결제 예정 금액이 보여요</div>' : '')}
      <div class="row" style="gap:6px;margin-top:10px;flex-wrap:wrap">
        <button class="btn sm sub" data-act="carddetail" data-id="${a.id}">실적 내역</button>
        ${(i.cs.benefits || []).length ? `<button class="btn sm sub" data-act="carddiscount" data-id="${a.id}">카드할인 입력</button>` : ''}
        ${a.type === 'credit' ? `<button class="btn sm sub" data-act="cardpay" data-id="${a.id}">카드값 결제 입력</button>` : ''}
      </div>
    </div>`;
  }).join('');
  return `<div class="top"><h1>카드</h1></div><div class="wrap">${billsCard(false)}${blocks || '<div class="empty">사용 중인 카드가 없어요. 자산 관리에서 카드를 추가하세요.</div>'}</div>`;
}

function openCardDetail(id) {
  const a = S.amap.get(id);
  openSheet(`${a.name} 실적`, () => {
    const i = cardInfo(a);
    const perf = C.cardPerformance(S.all, id, i.cur);
    const ben = i.benCur.rows.map(r => `<div class="catrow"><div class="row between"><span>${esc(r.b.name || '혜택')}${r.active ? '' : ' <span class="tag" style="background:var(--line);color:var(--sub)">전월실적 미달</span>'}</span><span class="num">${won(r.amt)}${Number(r.b.cap) > 0 ? ` / ${won(r.b.cap)}` : ''}</span></div><div class="muted">${r.count}건 해당</div></div>`).join('');
    return `${ben ? `<div class="card"><h3>이번 기간 혜택 (${fmtP(i.cur)})</h3>${ben}</div>` : ''}
      <div class="muted" style="margin:4px 4px 8px">실적 반영 ${perf.items.length}건 · ${won(perf.total)}원 (실적제외 태그는 빠짐)</div>
      ${dayBlocks([...perf.items].sort((x, y) => (x.t < y.t ? 1 : -1)), S.cfg.statsExclude)}`;
  });
}

function openCardSettings(id) {
  const a = S.amap.get(id);
  const cs = JSON.parse(JSON.stringify(a.card || {}));
  cs.benefits = cs.benefits || [];
  const banks = activeAssets().filter(x => ['bank', 'cash', 'pay'].includes(x.type));
  const inferred = C.inferPayDay(S.all, id);
  const benHtml = (b, idx) => `<div class="card" style="background:var(--bg);border:1px solid var(--line)" data-ben="${idx}">
      <div class="row between"><b>혜택 ${idx + 1}</b><button class="link exp" data-act="bendel" data-i="${idx}">삭제</button></div>
      <div class="field"><label>이름</label><input data-k="name" value="${esc(b.name || '')}" placeholder="예: 커피 10% 할인"></div>
      <div class="grid2">
        <div class="field"><label>방식</label><select data-k="type"><option value="rate" ${b.type !== 'fixed' ? 'selected' : ''}>% 할인</option><option value="fixed" ${b.type === 'fixed' ? 'selected' : ''}>건당 정액</option></select></div>
        <div class="field"><label>값 (% 또는 원)</label><input data-k="value" inputmode="decimal" value="${esc(b.value ?? '')}"></div>
        <div class="field"><label>월 한도 (원)</label><input data-k="cap" inputmode="decimal" value="${esc(b.cap ?? '')}" placeholder="없으면 비움"></div>
        <div class="field"><label>필요 전월실적 (원)</label><input data-k="minPerf" inputmode="decimal" value="${esc(b.minPerf ?? '')}" placeholder="없으면 비움"></div>
      </div>
      <div class="field"><label>해당 분류 (비우면 키워드만, 둘 다 비우면 전체)</label><div class="chips">${S.cfg.categories.expense.map(c => `<button class="chip ${(b.cats || []).includes(c) ? 'on' : ''}" data-act="bencat" data-i="${idx}" data-v="${esc(c)}">${esc(c)}</button>`).join('')}</div></div>
      <div class="field"><label>내용 키워드 (쉼표로 구분)</label><input data-k="keywords" value="${esc(b.keywords || '')}" placeholder="예: 스타벅스, 투썸"></div>
    </div>`;
  const draw = () => `
    <div class="card">
      <div class="grid2">
        <div class="field"><label>실적 기간 시작일</label><input id="cs_sd" inputmode="numeric" value="${esc(cs.perfStartDay || 1)}"><div class="muted">1이면 매월 1일~말일</div></div>
        <div class="field"><label>결제일</label><input id="cs_pd" inputmode="numeric" value="${esc(cs.payDay || '')}" placeholder="${inferred ? `자동: ${inferred}일` : '예: 14'}"><div class="muted">${inferred ? `비우면 지난 결제 기록 기준 ${inferred}일` : '매달 결제되는 날'}</div></div>
      </div>
      ${a.type === 'credit' ? `<div class="field"><label>이용 기간 시작일</label><input id="cs_bs" inputmode="numeric" value="${esc(cs.billStartDay || 1)}"><div class="muted">1이면 전월 1일~말일 사용분이 결제일에 나가요</div></div>` : ''}
      <div class="field"><label>결제 계좌</label><select id="cs_acc"><option value="">선택 안 함</option>${banks.map(b => `<option value="${b.id}" ${cs.payAccount === b.id ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select></div>
      <div class="field"><label>실적 구간 (원, 쉼표로 여러 개)</label><input id="cs_goals" value="${esc((cs.goals || []).join(', '))}" placeholder="예: 300000, 700000"></div>
    </div>
    <div id="benlist">${cs.benefits.map(benHtml).join('')}</div>
    <button class="btn sub block" data-act="benadd" style="margin-bottom:10px">+ 혜택 추가</button>
    <button class="btn block" data-act="cardsave" data-id="${id}">저장</button>`;
  const el = openSheet(`${a.name} 설정`, draw);
  const readForm = () => {
    cs.perfStartDay = Math.max(1, Math.min(28, parseInt(el.querySelector('#cs_sd').value, 10) || 1));
    cs.payDay = parseInt(el.querySelector('#cs_pd').value, 10) || null;
    if (el.querySelector('#cs_bs')) cs.billStartDay = Math.max(1, Math.min(28, parseInt(el.querySelector('#cs_bs').value, 10) || 1));
    cs.payAccount = el.querySelector('#cs_acc').value || null;
    cs.goals = el.querySelector('#cs_goals').value.split(',').map(x => C.evalAmount(x)).filter(x => Number.isFinite(x) && x > 0);
    el.querySelectorAll('[data-ben]').forEach(box => {
      const b = cs.benefits[+box.dataset.ben];
      box.querySelectorAll('[data-k]').forEach(inp => {
        const k = inp.dataset.k;
        let v = inp.value.trim();
        if (['value', 'cap', 'minPerf'].includes(k)) v = v === '' ? null : Number(String(v).replace(/,/g, ''));
        b[k] = v;
      });
    });
  };
  const redraw = () => { readForm(); el.querySelector('.sheetbody').innerHTML = draw(); };
  el._local = {
    benadd: () => { readForm(); cs.benefits.push({ name: '', type: 'rate', value: null, cap: null, minPerf: null, cats: [], keywords: '' }); el.querySelector('.sheetbody').innerHTML = draw(); },
    bendel: t => { readForm(); cs.benefits.splice(+t.dataset.i, 1); el.querySelector('.sheetbody').innerHTML = draw(); },
    bencat: t => { readForm(); const b = cs.benefits[+t.dataset.i]; b.cats = b.cats || []; const v = t.dataset.v; b.cats = b.cats.includes(v) ? b.cats.filter(x => x !== v) : [...b.cats, v]; el.querySelector('.sheetbody').innerHTML = draw(); },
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
  void redraw;
}

function openCardDiscount(id) {
  const a = S.amap.get(id);
  const i = cardInfo(a);
  openEntry(null, { k: 'e', a: id, c: S.cfg.categories.expense.includes('오차수정') ? '오차수정' : '', m: '카드할인', amt: -i.benPrev.total, note: `지난 기간(${fmtP(i.prev)}) 예상 할인 ${won(i.benPrev.total)}원이에요. 실제 할인 금액과 다르면 고쳐서 저장하세요.` });
}
function openCardPay(id) {
  const a = S.amap.get(id);
  const b = C.cardBills(S.all, a);
  const amt = b && b.pending ? b.pending.amt : Math.max(0, -(S.bal.get(id) || 0));
  const note = b && b.pending ? `${periodLabel(b.pending.period)} ${won(b.pending.amt)}원이에요. 실제 청구 금액과 다르면 고쳐서 저장하세요.` : '';
  openEntry(null, { k: 't', a: (a.card && a.card.payAccount) || C.lastPayAccount(S.all, id) || '', to: id, m: '카드정산 결제', amt, note });
}

// ---------------- 더보기 / 예산 ----------------
function viewMore() {
  const total = S.all.length;
  const first = S.all.length ? S.all[S.all.length - 1].t.slice(0, 10) : '-';
  return `<div class="top"><h1>더보기</h1></div>
  <div class="wrap">
    <div class="card">${budgetSummary()}</div>
    <div class="card menu">
      <button class="mi" data-act="budget"><span class="ic">🎯</span>예산<span class="arrow">›</span></button>
      <button class="mi" data-act="catmgr"><span class="ic">🏷️</span>분류 관리<span class="arrow">›</span></button>
      <button class="mi" data-act="assetmgr"><span class="ic">🏦</span>자산 관리<span class="arrow">›</span></button>
      <button class="mi" data-act="favmgr"><span class="ic">⭐</span>자주 쓰는 내역<span class="arrow">›</span></button>
      <button class="mi" data-act="import"><span class="ic">📥</span>가져오기<span class="arrow">›</span></button>
      <button class="mi" data-act="export"><span class="ic">📤</span>내보내기 / 백업<span class="arrow">›</span></button>
    </div>
    <div class="card">
      <div class="muted">${esc(S.user.email || '')}</div>
      <div class="muted">기록 ${total.toLocaleString()}건 · ${first} 부터</div>
      <button class="btn sm sub" data-act="logout" style="margin-top:10px">로그아웃</button>
    </div>
  </div>`;
}

function budgetRows(ym) {
  const [f, t] = monthRange(ym);
  return (S.cfg.budgets || []).map(b => {
    const spent = S.all.filter(r => r.k === 'e' && b.cats.includes(r.c) && r.t.slice(0, 10) >= f && r.t.slice(0, 10) <= t).reduce((s, r) => s + r.amt, 0);
    return { b, spent, left: b.amount - spent, pct: b.amount ? spent / b.amount * 100 : 0 };
  });
}
function budgetSummary() {
  const ym = C.todayStr().slice(0, 7);
  const rows = budgetRows(ym);
  if (!rows.length) return `<div class="row between"><div><b>예산</b><div class="muted">분류를 묶어서 월 예산을 정해보세요</div></div><button class="btn sm" data-act="budget">설정</button></div>`;
  const d = new Date();
  const dayPct = d.getDate() / C.daysIn(d.getFullYear(), d.getMonth() + 1) * 100;
  return `<div class="row between" style="margin-bottom:6px"><b>${ymLabel(ym)} 예산</b><button class="link" data-act="budget">자세히</button></div>` +
    rows.map(r => `<div class="catrow"><div class="row between"><span>${esc(r.b.name)}</span><span class="num ${r.left < 0 ? 'exp' : ''}">${won(r.spent)} / ${won(r.b.amount)}</span></div><div class="bar ${r.pct > 100 ? 'over' : ''}" style="margin-top:6px;position:relative"><i style="width:${Math.min(100, r.pct)}%;${r.pct > dayPct && r.pct <= 100 ? 'background:var(--warn)' : ''}"></i></div></div>`).join('') +
    `<div class="progress-note">이번 달 ${Math.round(dayPct)}% 지남 · 주황색은 날짜보다 빨리 쓰는 중</div>`;
}

function openBudget() {
  const el = openSheet('예산', () => {
    const rows = budgetRows(S.budYm);
    return `<div class="row between" style="margin-bottom:10px"><div class="monthnav"><button class="iconbtn" data-act="budnav" data-v="-1">◀</button><div class="lbl" style="font-size:16px">${ymLabel(S.budYm)}</div><button class="iconbtn" data-act="budnav" data-v="1">▶</button></div></div>
      ${rows.map(r => `<div class="card"><div class="row between"><b>${esc(r.b.name)}</b><button class="link" data-act="budedit" data-id="${r.b.id}">수정</button></div>
        <div class="row between" style="margin-top:6px"><span class="muted">${r.b.cats.map(esc).join(', ')}</span></div>
        <div class="row between" style="margin-top:6px"><span class="num ${r.left < 0 ? 'exp' : ''}">${won(r.spent)} / ${won(r.b.amount)}</span><span class="muted num">${r.left >= 0 ? `${won(r.left)} 남음` : `${won(-r.left)} 초과`}</span></div>
        <div class="bar ${r.pct > 100 ? 'over' : ''}" style="margin-top:6px"><i style="width:${Math.min(100, r.pct)}%"></i></div></div>`).join('') || '<div class="empty">아직 예산이 없어요</div>'}
      <button class="btn block" data-act="budedit">+ 예산 추가</button>`;
  });
  void el;
}

function openBudgetEdit(id) {
  const b = id ? JSON.parse(JSON.stringify(S.cfg.budgets.find(x => x.id === id))) : { id: rid(6), name: '', cats: [], amount: 0 };
  const el = openSheet(id ? '예산 수정' : '예산 추가', () => `
    <div class="card">
      <div class="field"><label>이름</label><input id="bn" value="${esc(b.name)}" placeholder="예: 생활비, 데이트"></div>
      <div class="field"><label>월 예산 (원)</label><input id="ba" class="num" inputmode="decimal" value="${b.amount || ''}"></div>
      <div class="field"><label>포함할 분류</label><div class="chips">${S.cfg.categories.expense.map(c => `<button class="chip ${b.cats.includes(c) ? 'on' : ''}" data-act="budcat" data-v="${esc(c)}">${esc(c)}</button>`).join('')}</div></div>
      <button class="btn block" data-act="budsave">저장</button>
      ${id ? '<button class="btn danger block" data-act="buddel" style="margin-top:8px">삭제</button>' : ''}
    </div>`);
  const read = () => { b.name = el.querySelector('#bn').value.trim(); b.amount = C.evalAmount(el.querySelector('#ba').value) || 0; };
  el._local = {
    budcat: t => { read(); const v = t.dataset.v; b.cats = b.cats.includes(v) ? b.cats.filter(x => x !== v) : [...b.cats, v]; t.classList.toggle('on'); },
    budsave: async () => {
      read();
      if (!b.name || !b.amount || !b.cats.length) { toast('이름, 금액, 분류를 넣어주세요'); return; }
      const list = S.cfg.budgets || [];
      const i = list.findIndex(x => x.id === b.id);
      if (i >= 0) list[i] = b; else list.push(b);
      S.cfg.budgets = list;
      closeSheet(); await saveCfg(); render(); toast('저장했어요');
    },
    buddel: async () => {
      if (!confirm('이 예산을 삭제할까요?')) return;
      S.cfg.budgets = S.cfg.budgets.filter(x => x.id !== b.id);
      closeSheet(); await saveCfg(); render();
    },
  };
}

// ---------------- 입력 / 수정 ----------------
function openEntry(tx, preset = {}) {
  const editing = !!tx;
  const f = tx ? JSON.parse(JSON.stringify(tx)) : {
    id: rid(), k: preset.k || 'e', amt: preset.amt ?? '', a: preset.a ?? (S.lastAsset || (activeAssets()[0] || {}).id), to: preset.to || '',
    c: preset.c ?? '', m: preset.m || '', tags: [], x: '',
    t: `${S.listMode === 'cal' && S.selDay ? S.selDay : C.todayStr()} ${C.nowTime()}`, src: 'app',
  };
  const touched = { c: !!preset.c || editing, a: !!preset.a || editing };
  const assetOpts = (sel, list) => list.map(a => `<option value="${a.id}" ${a.id === sel ? 'selected' : ''}>${esc(a.name)}</option>`).join('');
  const draw = () => {
    const assets = activeAssets();
    const allA = sortedAssets();
    const useList = (id) => (id && !assets.find(a => a.id === id)) ? allA : assets;
    const tagSet = ['선결제', '실적제외'];
    const extraTags = (f.tags || []).filter(t => !tagSet.includes(t));
    const favs = (S.cfg.favorites || []).filter(x => x.k === f.k);
    return `
    ${preset.note ? `<div class="card" style="background:var(--accent-soft)">${esc(preset.note)}</div>` : ''}
    ${!editing && favs.length ? `<div class="chips" style="margin-bottom:10px">${favs.map((x, i) => `<button class="chip" data-act="usefav" data-i="${(S.cfg.favorites || []).indexOf(x)}">⭐ ${esc(x.m || x.c)}</button>`).join('')}</div>` : ''}
    <div class="seg full" style="margin-bottom:12px">
      ${[['e', '지출'], ['i', '수입'], ['t', '이체']].map(([k, n]) => `<button class="${f.k === k ? 'on' : ''}" data-act="ekind" data-v="${k}">${n}</button>`).join('')}
      ${f.k === 'adj' ? '<button class="on">잔액조정</button>' : ''}
    </div>
    <div class="field">
      <input id="e_amt" class="amtinput num" inputmode="decimal" placeholder="0" value="${f.amt === '' ? '' : esc(String(f.amt))}" autocomplete="off">
      <div class="calcrow">${['+', '-', '×', '÷', '='].map(o => `<button data-act="calc" data-v="${o}">${o}</button>`).join('')}<button data-act="calc" data-v="neg" title="마이너스">±</button></div>
    </div>
    <div class="grid2">
      <div class="field"><label>날짜</label><input id="e_date" type="date" value="${f.t.slice(0, 10)}"></div>
      <div class="field"><label>시간</label><input id="e_time" type="time" value="${f.t.length > 10 ? f.t.slice(11, 16) : ''}"></div>
    </div>
    <div class="field"><label>내용</label><input id="e_memo" list="memolist" value="${esc(f.m || '')}" placeholder="예: 점심 김밥천국" autocomplete="off"></div>
    <div class="${f.k === 't' ? 'grid2' : ''}">
      <div class="field"><label>${f.k === 't' ? '보내는 자산' : '자산'}</label><select id="e_asset">${f.a ? '' : '<option value="">선택</option>'}${assetOpts(f.a, useList(f.a))}</select></div>
      ${f.k === 't' ? `<div class="field"><label>받는 자산</label><select id="e_to"><option value="">선택</option>${assetOpts(f.to, useList(f.to))}</select></div>` : ''}
    </div>
    ${f.k === 'e' || f.k === 'i' ? `<div class="field"><label>분류</label><div class="chips">${cats(f.k).map(c => `<button class="chip ${f.c === c ? 'on' : ''}" data-act="ecat" data-v="${esc(c)}">${esc(c)}</button>`).join('')}<button class="chip ghost" data-act="newcat">+ 추가</button></div></div>` : ''}
    <div class="field"><label>태그</label><div class="chips">${tagSet.map(t => `<button class="chip ${(f.tags || []).includes(t) ? 'on' : ''}" data-act="etag" data-v="${t}">${t}</button>`).join('')}${extraTags.map(t => `<button class="chip on" data-act="etag" data-v="${esc(t)}">${esc(t)} ✕</button>`).join('')}<button class="chip ghost" data-act="newtag">+ 태그</button></div></div>
    <div class="field"><label>메모</label><input id="e_x" value="${esc(f.x || '')}" placeholder="추가로 적어둘 것"></div>
    <button class="btn block" data-act="esave">${editing ? '수정 저장' : '저장'}</button>
    ${!editing ? '<button class="btn sub block" data-act="esavenext" style="margin-top:8px">저장하고 계속 입력</button>' : ''}
    <div class="row" style="gap:8px;margin-top:10px;justify-content:center;flex-wrap:wrap">
      ${f.k !== 'adj' ? '<button class="link" data-act="efav">⭐ 자주 쓰는 내역에 추가</button>' : ''}
      ${editing ? '<button class="link" data-act="ecopy">복사해서 새로 입력</button><button class="link exp" data-act="edel">삭제</button>' : ''}
    </div>
    ${editing && tx.src && tx.src !== 'app' ? `<div class="muted" style="text-align:center;margin-top:8px">가져온 기록 (${{ weple: '위플가계부', ventoy: '벤토이', pyeon: '편한가계부', bank: '엑셀 가져오기' }[tx.src] || tx.src})</div>` : ''}
    <datalist id="memolist">${[...S.memoIdx.keys()].slice(0, 400).map(m => `<option value="${esc(m)}">`).join('')}</datalist>`;
  };
  const bind = el => {
    const amt = el.querySelector('#e_amt');
    amt.addEventListener('blur', () => { const v = C.evalAmount(amt.value); if (Number.isFinite(v) && /[+\-*/×÷]/.test(amt.value.replace(/^-/, ''))) amt.value = v; });
    el.querySelector('#e_memo').addEventListener('change', e => {
      const hit = S.memoIdx.get(e.target.value.trim());
      if (!hit) return;
      read();
      if (!touched.c && hit.k === f.k && hit.c) f.c = hit.c;
      if (!touched.a && hit.a && S.amap.get(hit.a) && !S.amap.get(hit.a).closed) f.a = hit.a;
      if (f.k === 't' && hit.to && !f.to) f.to = hit.to;
      redraw();
    });
  };
  const el = openSheet(editing ? '기록 수정' : '새 기록', draw, el => {
    bind(el);
    if (!editing && !preset.amt) setTimeout(() => el.querySelector('#e_amt').focus(), 50);
  });
  const read = () => {
    const q = s => el.querySelector(s);
    f.amt = q('#e_amt').value;
    const time = q('#e_time').value;
    f.t = q('#e_date').value + (time ? ` ${time}` : '');
    f.m = q('#e_memo').value.trim();
    f.a = q('#e_asset').value;
    if (q('#e_to')) f.to = q('#e_to').value;
    f.x = q('#e_x').value.trim();
  };
  const redraw = () => { const body = el.querySelector('.sheetbody'); const st = body.scrollTop; body.innerHTML = draw(); body.scrollTop = st; bind(el); };
  const save = async (next) => {
    read();
    const amt = C.evalAmount(f.amt);
    if (!Number.isFinite(amt) || amt === 0) { toast('금액을 입력해주세요'); return; }
    if (!f.t || f.t.length < 10) { toast('날짜를 입력해주세요'); return; }
    if (!f.a) { toast('자산을 골라주세요'); return; }
    if (f.k === 't' && (!f.to || f.to === f.a)) { toast('받는 자산을 골라주세요'); return; }
    if ((f.k === 'e' || f.k === 'i') && !f.c) { toast('분류를 골라주세요'); return; }
    const rec = { id: f.id, t: f.t, k: f.k, amt, a: f.a, src: f.src || 'app' };
    if (f.k === 't') rec.to = f.to;
    if (f.k === 'e' || f.k === 'i') rec.c = f.c;
    if (f.k === 'adj' && f.c) rec.c = f.c;
    if (f.m) rec.m = f.m;
    if (f.tags && f.tags.length) rec.tags = f.tags;
    if (f.x) rec.x = f.x;
    S.lastAsset = f.a;
    if (!next) closeSheet();
    await saveTx(rec, editing ? tx : null);
    toast(editing ? '수정했어요' : '저장했어요');
    if (next) {
      f.id = rid(); f.amt = ''; f.m = ''; f.x = ''; f.tags = []; touched.c = false;
      redraw();
      el.querySelector('#e_amt').focus();
    }
  };
  el._local = {
    ekind: t => { read(); f.k = t.dataset.v; if (!cats(f.k).includes(f.c)) f.c = ''; redraw(); },
    ecat: t => { read(); f.c = t.dataset.v; touched.c = true; redraw(); },
    etag: t => { read(); const v = t.dataset.v; f.tags = (f.tags || []).includes(v) ? f.tags.filter(x => x !== v) : [...(f.tags || []), v]; redraw(); },
    newtag: () => { read(); const v = (prompt('태그 이름') || '').trim(); if (v && !(f.tags || []).includes(v)) f.tags = [...(f.tags || []), v]; redraw(); },
    newcat: async () => {
      read();
      const v = (prompt(`새 ${f.k === 'i' ? '수입' : '지출'} 분류 이름`) || '').trim();
      if (!v) return;
      const key = f.k === 'i' ? 'income' : 'expense';
      if (!S.cfg.categories[key].includes(v)) { S.cfg.categories[key].push(v); await saveCfg(); }
      f.c = v; touched.c = true; redraw();
    },
    calc: t => {
      const inp = el.querySelector('#e_amt');
      const v = t.dataset.v;
      if (v === '=') { const r = C.evalAmount(inp.value); if (Number.isFinite(r)) inp.value = r; }
      else if (v === 'neg') { const r = C.evalAmount(inp.value); inp.value = Number.isFinite(r) ? -r : '-'; }
      else inp.value = inp.value + v;
      inp.focus();
    },
    usefav: t => {
      const x = S.cfg.favorites[+t.dataset.i];
      read();
      Object.assign(f, { k: x.k, c: x.c || '', a: x.a || f.a, to: x.to || '', m: x.m || '', tags: x.tags ? [...x.tags] : [] });
      if (x.amt) f.amt = x.amt;
      touched.c = true; touched.a = true;
      redraw();
    },
    efav: async () => {
      read();
      const amt = C.evalAmount(f.amt);
      const fav = { k: f.k, c: f.c || null, a: f.a || null, to: f.to || null, m: f.m || '', tags: f.tags || [], amt: Number.isFinite(amt) && amt ? amt : null };
      S.cfg.favorites = [...(S.cfg.favorites || []), fav];
      await saveCfg();
      toast('자주 쓰는 내역에 추가했어요');
    },
    ecopy: () => { read(); closeSheet(); const c = { ...f }; openEntry(null, { k: c.k, a: c.a, to: c.to, c: c.c, m: c.m, amt: C.evalAmount(c.amt) }); },
    edel: async () => { if (!confirm('이 기록을 삭제할까요?')) return; closeSheet(); await saveTx(null, tx); toast('삭제했어요'); },
    esave: () => save(false),
    esavenext: () => save(true),
  };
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
    setTimeout(() => inp.focus(), 50);
  });
  el._refresh = null;
}

function openFilter() {
  openSheet('필터', () => `
    <div class="card"><h3>자산</h3><div class="chips">${sortedAssets().map(a => `<button class="chip ${S.filter.a === a.id ? 'on' : ''}" data-act="setfilter" data-k="a" data-v="${a.id}">${esc(a.name)}</button>`).join('')}</div></div>
    <div class="card"><h3>분류</h3><div class="chips">${[...new Set([...S.cfg.categories.expense, ...S.cfg.categories.income])].map(c => `<button class="chip ${S.filter.c === c ? 'on' : ''}" data-act="setfilter" data-k="c" data-v="${esc(c)}">${esc(c)}</button>`).join('')}</div></div>
    <button class="btn sub block" data-act="clearfilter" data-v="all">필터 해제</button>`);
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
    if (!confirm(`기록 ${n.toLocaleString()}건, 자산 ${d.assets.length}개를 넣어요.\n지금 앱에 있는 기록 ${S.all.length.toLocaleString()}건은 지워져요. 진행할까요?`)) return;
    msg.textContent = '넣는 중…';
    const map = C.groupByMonth(d.transactions);
    for (const ym of S.months.keys()) if (!map.has(ym)) map.set(ym, []);
    const cfg = defaultCfg();
    cfg.assets = d.assets;
    cfg.categories = d.categories;
    if (d.format === 'cashbook-backup') Object.assign(cfg, { favorites: d.favorites || [], budgets: d.budgets || [], statsExclude: d.statsExclude || [] });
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
  openSheet('내보내기 / 백업', () => `
    <div class="card"><h3>전체 백업 (JSON)</h3><div class="muted" style="margin-bottom:10px">기록·자산·분류·예산·카드 설정까지 전부 들어가요. 가져오기 → 통합 파일로 되살릴 수 있어요.</div><button class="btn block" data-act="exjson">백업 파일 받기</button></div>
    <div class="card"><h3>엑셀용 (CSV)</h3><div class="muted" style="margin-bottom:10px">엑셀이나 구글 시트에서 열 수 있어요.</div><button class="btn sub block" data-act="excsv">CSV 받기</button></div>`);
}
function exportJSON() {
  const d = { format: 'cashbook-backup', version: 1, createdAt: C.todayStr(), assets: S.cfg.assets, categories: S.cfg.categories, favorites: S.cfg.favorites, budgets: S.cfg.budgets, statsExclude: S.cfg.statsExclude, transactions: [...S.all].reverse() };
  download(`가계부 백업 ${C.todayStr()}.json`, JSON.stringify(d), 'application/json');
}
function exportCSV() {
  download(`가계부 ${C.todayStr()}.csv`, C.toCSV([...S.all].reverse(), assetName), 'text/csv;charset=utf-8');
}

// ---------------- 시트 (팝업) ----------------
function openSheet(title, draw, mount) {
  const bg = document.createElement('div');
  bg.className = 'sheetbg';
  bg.innerHTML = `<div class="sheet" role="dialog"><div class="sheethead"><h2>${esc(title)}</h2><button class="iconbtn" data-act="close">✕</button></div><div class="sheetbody">${draw()}</div></div>`;
  bg._draw = draw;
  bg._mount = mount;
  bg._refresh = null;
  bg.addEventListener('click', e => { if (e.target === bg) closeSheet(); });
  sheets.appendChild(bg);
  document.body.style.overflow = 'hidden';
  history.pushState({ sheet: sheets.children.length }, '');
  mount && mount(bg);
  return bg;
}
function closeSheet(fromPop) {
  const last = sheets.lastElementChild;
  if (!last) return;
  last.remove();
  if (!sheets.children.length) document.body.style.overflow = '';
  if (!fromPop) { S._skipPop = true; history.back(); }
}
window.addEventListener('popstate', () => {
  if (S._skipPop) { S._skipPop = false; return; }
  if (sheets.children.length) closeSheet(true);
});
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
    case 'tab': S.tab = t.dataset.v; window.scrollTo(0, 0); render(); break;
    case 'new': openEntry(null); break;
    case 'edit': { const r = S.all.find(x => x.id === t.dataset.id); if (r) openEntry(r); break; }
    case 'ym': S.ym = C.addMonths(S.ym, +t.dataset.v); S.selDay = null; render(); break;
    case 'listmode': S.listMode = t.dataset.v; render(); break;
    case 'flow': S.flow = t.dataset.v; S._keepScroll = true; render(); break;
    case 'selday': S.selDay = S.selDay === t.dataset.v ? null : t.dataset.v; S._keepScroll = true; render(); break;
    case 'search': openSearch(); break;
    case 'filter': openFilter(); break;
    case 'setfilter': S.filter[t.dataset.k] = S.filter[t.dataset.k] === t.dataset.v ? null : t.dataset.v; closeSheet(); render(); break;
    case 'clearfilter': if (t.dataset.v === 'all') { S.filter = { a: null, c: null }; closeSheet(); } else S.filter[t.dataset.v] = null; render(); break;
    case 'statmode': S.statMode = t.dataset.v; render(); break;
    case 'statkind': S.statKind = t.dataset.v; S._keepScroll = true; render(); break;
    case 'statnav':
      if (S.statMode === 'month') S.statYm = C.addMonths(S.statYm, +t.dataset.v);
      else S.statYear = String(+S.statYear + +t.dataset.v);
      render(); break;
    case 'catdetail': openCatDetail(t.dataset.v); break;
    case 'asset': live(openAssetWrap(t.dataset.id)); break;
    case 'adjust': openAdjust(t.dataset.id); break;
    case 'adjustsave': await doAdjust(t.dataset.id); break;
    case 'assetmgr': live(openAssetMgrWrap()); break;
    case 'assetedit': openAssetEdit(t.dataset.id); break;
    case 'filterasset': S.filter = { a: t.dataset.id, c: null }; S.tab = 'list'; while (sheets.children.length) closeSheet(); render(); break;
    case 'cardset': openCardSettings(t.dataset.id); break;
    case 'carddetail': live(openCardDetailWrap(t.dataset.id)); break;
    case 'carddiscount': openCardDiscount(t.dataset.id); break;
    case 'cardpay': openCardPay(t.dataset.id); break;
    case 'budget': live(openBudgetWrap()); break;
    case 'budnav': S.budYm = C.addMonths(S.budYm, +t.dataset.v); refreshSheets(); break;
    case 'budedit': openBudgetEdit(t.dataset.id); break;
    case 'catmgr': openCatMgr(); break;
    case 'favmgr': openFavMgr(); break;
    case 'import': openImport(); break;
    case 'export': openExport(); break;
    case 'exjson': exportJSON(); break;
    case 'excsv': exportCSV(); break;
    default: break;
  }
});

// live 시트 래퍼: 마지막에 연 시트를 반환
function lastSheet() { return sheets.lastElementChild; }
function openAssetWrap(id) { openAsset(id); return lastSheet(); }
function openAssetMgrWrap() { openAssetMgr(); return lastSheet(); }
function openCardDetailWrap(id) { openCardDetail(id); return lastSheet(); }
function openBudgetWrap() { openBudget(); return lastSheet(); }

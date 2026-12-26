// 가계부 핵심 계산 (화면·서버와 무관한 순수 함수)

export const KIND = { e: '지출', i: '수입', t: '이체', adj: '잔액조정' };
export const ASSET_TYPES = [
  ['cash', '현금'], ['bank', '은행'], ['pay', '페이'], ['check', '체크카드'],
  ['credit', '신용카드'], ['invest', '투자'], ['loan', '대출'], ['etc', '기타'],
];
export const typeName = t => (ASSET_TYPES.find(x => x[0] === t) || [0, '기타'])[1];

export const DEFAULT_CATEGORIES = {
  expense: ['식비', '카페/간식', '마트/편의점', '교통/차량', '생활용품', '쇼핑', '문화생활', '의료', '통신비', '주거/관리비', '경조사/회비', '보험료', '정기결제', '기타'],
  income: ['월급', '상여', '용돈', '이자', '캐시백', '기타'],
};

export const pad = n => String(n).padStart(2, '0');
export const won = n => {
  const v = Math.round(Number(n) || 0);
  return (v < 0 ? '-' : '') + Math.abs(v).toLocaleString('ko-KR');
};
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const rid = (n = 10) => {
  const a = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let s = '';
  const buf = (globalThis.crypto && crypto.getRandomValues) ? crypto.getRandomValues(new Uint8Array(n)) : null;
  for (let i = 0; i < n; i++) s += a[buf ? buf[i] % 36 : Math.floor(Math.random() * 36)];
  return s;
};

export const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const todayStr = () => ymd(new Date());
export const nowTime = () => { const d = new Date(); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
export const parseDate = s => { const [y, m, d] = s.slice(0, 10).split('-').map(Number); return new Date(y, m - 1, d); };
export const addMonths = (ym, n) => {
  let [y, m] = ym.split('-').map(Number);
  m += n;
  while (m > 12) { m -= 12; y++; }
  while (m < 1) { m += 12; y--; }
  return `${y}-${pad(m)}`;
};
export const daysIn = (y, m) => new Date(y, m, 0).getDate();
export const DOW = ['일', '월', '화', '수', '목', '금', '토'];

// 금액 입력: 1,000+2000*3 같은 계산식 허용
export function evalAmount(str) {
  if (str == null) return NaN;
  let s = String(str).replace(/,/g, '').replace(/×/g, '*').replace(/÷/g, '/').replace(/\s/g, '');
  if (s === '') return NaN;
  if (!/^[-+*/.\d()]+$/.test(s)) return NaN;
  s = s.replace(/[-+*/.]+$/, '');
  try {
    // eslint-disable-next-line no-new-func
    const v = Function(`"use strict";return (${s})`)();
    return Number.isFinite(v) ? Math.round(v) : NaN;
  } catch { return NaN; }
}

// ---------- 집계 ----------
export function isCounted(r, exclude) {
  return (r.k === 'e' || r.k === 'i') && !(exclude && exclude.includes(r.c));
}

export function sumPeriod(list, from, to, exclude) {
  let inc = 0, exp = 0;
  for (const r of list) {
    const d = r.t.slice(0, 10);
    if (d < from || d > to) continue;
    if (!isCounted(r, exclude)) continue;
    if (r.k === 'e') exp += r.amt; else inc += r.amt;
  }
  return { inc, exp, net: inc - exp };
}

export function byCategory(list, from, to, kind, exclude) {
  const m = new Map();
  let total = 0;
  for (const r of list) {
    if (r.k !== kind) continue;
    const d = r.t.slice(0, 10);
    if (d < from || d > to) continue;
    if (!isCounted(r, exclude)) continue;
    const c = r.c || '미분류';
    m.set(c, (m.get(c) || 0) + r.amt);
    total += r.amt;
  }
  return { total, rows: [...m.entries()].sort((a, b) => b[1] - a[1]) };
}

// 자산 잔액. 연결계좌가 있는 체크카드의 지출·수입은 연결계좌에서 빠짐
// 옛날 기록(먼저 안 불러오는 기간)의 자산별 합계 — 잔액 계산의 출발점
export function balanceBase(list) {
  const t = {}, a = {};
  const add = (o, id, v) => { if (id) o[id] = (o[id] || 0) + v; };
  for (const r of list) {
    if (r.k === 'e') add(t, r.a, -r.amt);
    else if (r.k === 'i') add(t, r.a, r.amt);
    else if (r.k === 't') { add(t, r.a, -r.amt); add(t, r.to, r.amt); }
    else if (r.k === 'adj') add(a, r.a, r.amt);
  }
  return { t, a };
}
export function computeBalances(list, assets, base) {
  const amap = new Map(assets.map(a => [a.id, a]));
  const target = id => {
    const a = amap.get(id);
    return a && a.type === 'check' && a.linked && amap.has(a.linked) ? a.linked : id;
  };
  const bal = new Map(assets.map(a => [a.id, 0]));
  const add = (id, v) => bal.set(id, (bal.get(id) || 0) + v);
  for (const r of list) {
    if (r.k === 'e') add(target(r.a), -r.amt);
    else if (r.k === 'i') add(target(r.a), r.amt);
    else if (r.k === 't') { add(target(r.a), -r.amt); if (r.to) add(target(r.to), r.amt); }
    else if (r.k === 'adj') add(r.a, r.amt);
  }
  if (base) {
    for (const [id, v] of Object.entries(base.t || {})) add(target(id), v);
    for (const [id, v] of Object.entries(base.a || {})) add(id, v);
  }
  return bal;
}

// ---------- 카드 실적 ----------
// startDay=1 이면 매월 1일~말일. 그 외엔 이번 달 startDay일 ~ 다음 달 (startDay-1)일
export function periodOf(dateStr, startDay = 1) {
  const d = parseDate(dateStr);
  let y = d.getFullYear(), m = d.getMonth() + 1;
  const sd = Math.max(1, Math.min(28, Number(startDay) || 1));
  if (sd === 1) return [`${y}-${pad(m)}-01`, `${y}-${pad(m)}-${pad(daysIn(y, m))}`];
  if (d.getDate() < sd) { m--; if (m < 1) { m = 12; y--; } }
  const start = `${y}-${pad(m)}-${pad(sd)}`;
  let ny = y, nm = m + 1; if (nm > 12) { nm = 1; ny++; }
  const end = `${ny}-${pad(nm)}-${pad(sd - 1)}`;
  return [start, end];
}
export function prevPeriod(period, startDay = 1) {
  const d = parseDate(period[0]);
  d.setDate(d.getDate() - 1);
  return periodOf(ymd(d), startDay);
}

// 카드 실적: 기간 안의 그 카드 지출 (마이너스 기록은 차감하지 않음)
//  - '실적제외' 태그: 확정 제외 / r.pf === 'in': 확정 포함
//  - 카드 설정 perfRules(상품권·충전·할부 등)와 perfEx 혜택(할인받은 결제)에 걸리면 '제외 후보'로 자동으로 뺌
const INST_RE = /\(\d+\/\d+\)/;
export function perfRuleHit(rule, r) {
  if (rule.off) return false;
  const memo = ((r.m || '') + ' ' + (r.x || '')).toLowerCase();
  if (splitKw(rule.exKeywords).some(k => memo.includes(k))) return false;
  if ((rule.cats || []).includes(r.c)) return true;
  if (rule.inst && INST_RE.test(r.m || '')) return true;
  return splitKw(rule.keywords).some(k => memo.includes(k));
}
const perfCache = new WeakMap();
export function cardPerformance(list, card, period, depth = 3) {
  if (typeof card === 'string') card = { id: card };
  const cs = card.card || {};
  let cache = perfCache.get(list);
  if (!cache) { cache = new Map(); perfCache.set(list, cache); }
  const key = `${card.id}|${period[0]}|${period[1]}|${depth}`;
  const hit = cache.get(key);
  if (hit && hit.cs === card.card) return hit.res;
  const txs = [];
  for (const r of list) {
    if (r.k !== 'e' || r.a !== card.id || !(r.amt > 0)) continue;
    const d = r.t.slice(0, 10);
    if (d < period[0] || d > period[1]) continue;
    txs.push(r);
  }
  const ex = new Map();
  for (const r of txs) {
    if (r.tags && r.tags.includes('실적제외')) { ex.set(r.id, { reason: '직접 뺌', confirmed: true }); continue; }
    if (r.pf === 'in') continue;
    const rule = (cs.perfRules || []).find(x => perfRuleHit(x, r));
    if (rule) ex.set(r.id, { reason: rule.reason, confirmed: false });
  }
  if ((cs.benefits || []).some(b => b.perfEx && benefitOn(b, cs))) {
    const sd = cs.perfStartDay || 1;
    const pp = prevPeriod(period, sd);
    const prevPerf = depth > 0 ? cardPerformance(list, card, pp, depth - 1).total
      : list.reduce((s, r) => s + (r.k === 'e' && r.a === card.id && r.amt > 0 && r.t.slice(0, 10) >= pp[0] && r.t.slice(0, 10) <= pp[1] && !(r.tags || []).includes('실적제외') ? r.amt : 0), 0);
    const res = calcBenefits(list, card, period, prevPerf);
    for (const row of res.rows) {
      if (!row.b.perfEx) continue;
      for (const it of row.items) {
        if (!(it.v > 0) || ex.has(it.r.id) || it.r.pf === 'in') continue;
        ex.set(it.r.id, { reason: `${row.b.name} 할인 받음`, confirmed: false });
      }
    }
  }
  const items = [], excluded = [];
  let total = 0, pending = 0;
  for (const r of txs) {
    const e = ex.get(r.id);
    if (e) { excluded.push({ r, ...e }); if (!e.confirmed) pending++; }
    else { items.push(r); total += r.amt; }
  }
  const res = { total, items, excluded, pending };
  cache.set(key, { cs: card.card, res });
  return res;
}

const splitKw = v => String(v || '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean);
export function benefitMatches(b, r) {
  const memo = ((r.m || '') + ' ' + (r.x || '')).toLowerCase();
  if (splitKw(b.exKeywords).some(k => memo.includes(k))) return false;
  const cats = b.cats || [];
  const kws = splitKw(b.keywords);
  if (!cats.length && !kws.length) return true;
  if (cats.includes(r.c)) return true;
  return kws.some(k => memo.includes(k));
}
export function benefitExcluded(cs, r) {
  if ((cs.exCats || []).includes(r.c)) return true;
  const exKw = splitKw(cs.exKeywords);
  return exKw.length > 0 && exKw.some(k => ((r.m || '') + ' ' + (r.x || '')).toLowerCase().includes(k));
}
export function benefitOn(b, cs) {
  if (!b.group) return true;
  return String((cs.choices || {})[b.group] ?? '') === String(b.choice);
}
// 전월실적 구간 값: [[실적, 값], ...] 중 실적 이상인 가장 높은 구간
// Firebase는 목록 안에 목록을 저장하지 못함 → 저장 직전에 [a, b] 를 { p: a, v: b } 로 바꿈
export function fixNestedArrays(v) {
  if (Array.isArray(v)) return v.map(x => (Array.isArray(x) ? (x.length === 2 ? { p: x[0], v: x[1] } : { items: fixNestedArrays(x) }) : fixNestedArrays(x)));
  if (v && typeof v === 'object') { const o = {}; for (const k of Object.keys(v)) o[k] = fixNestedArrays(v[k]); return o; }
  return v;
}
export function hasNestedArrays(v) {
  if (Array.isArray(v)) return v.some(x => Array.isArray(x) || hasNestedArrays(x));
  if (v && typeof v === 'object') return Object.values(v).some(hasNestedArrays);
  return false;
}
export function tierValue(tiers, perf, dflt) {
  if (!Array.isArray(tiers) || !tiers.length) return dflt;
  let v = 0;
  const pv = t => (Array.isArray(t) ? [Number(t[0]), Number(t[1])] : [Number(t.p), Number(t.v)]); // 예전 [실적, 값] 모양도 읽음
  for (const [min, val] of tiers.map(pv).sort((x, y) => x[0] - y[0])) if (perf >= min) v = val;
  return v;
}
export function benefitLimits(b, prevPerf) {
  const cap = tierValue(b.capTiers, prevPerf, Number(b.cap) || 0);
  const maxCount = tierValue(b.countTiers, prevPerf, Number(b.maxCount) || 0);
  return { cap, maxCount };
}

// 결과: total = 할인 합계, point = 적립 합계, perk = 기타 혜택(멤버십 등) 금액
export function calcBenefits(list, card, period, prevPerf) {
  const cs = card.card || {};
  // 카드의 '혜택 계산에서 빼는 분류·키워드'는 직접 혜택을 고른 결제(r.ben)에는 적용하지 않음
  const txs = list.filter(r => r.k === 'e' && r.a === card.id && r.amt > 0 && r.t.slice(0, 10) >= period[0] && r.t.slice(0, 10) <= period[1]
    && ((r.ben && r.ben !== '-') || !benefitExcluded(cs, r)))
    .sort((x, y) => (x.t < y.t ? -1 : x.t > y.t ? 1 : 0));
  const claimed = new Set();
  const rows = [];
  const run = (b, pool) => {
    const active = !(Number(b.minPerf) > 0) || prevPerf >= Number(b.minPerf);
    const { cap, maxCount } = benefitLimits(b, prevPerf);
    let amt = 0, count = 0, base = 0;
    const items = [];
    if (b.type === 'monthly') {
      if (active) amt = Number(b.value) || 0;
    } else {
      for (const r of pool) {
        if (Number(b.minAmt) > 0 && r.amt < Number(b.minAmt)) continue;
        // 입력할 때 혜택을 직접 고른 기록은 그걸 따름 ('-' = 혜택 없음)
        if (r.ben ? r.ben !== b.name : !benefitMatches(b, r)) continue;
        claimed.add(r.id);
        if (!active) { count++; continue; }
        if (maxCount && count >= maxCount) { count++; items.push({ r, v: 0 }); continue; }
        let v = b.type === 'fixed' ? Math.min(Number(b.value) || 0, r.amt) : Math.floor(r.amt * (Number(b.value) || 0) / 100);
        if (cap > 0) v = Math.max(0, Math.min(v, cap - amt));
        amt += v; base += r.amt; count++;
        items.push({ r, v });
      }
    }
    return { b, active, amt, count, base, cap, maxCount, items, kind: b.kind || 'discount' };
  };
  const on = (cs.benefits || []).filter(b => benefitOn(b, cs));
  for (const b of on) if (!b.base) rows.push(run(b, txs));
  for (const b of on) if (b.base) rows.push(run(b, txs.filter(r => !claimed.has(r.id))));
  // 원래 순서대로
  rows.sort((x, y) => on.indexOf(x.b) - on.indexOf(y.b));
  let total = 0, point = 0, perk = 0;
  for (const r of rows) { if (r.kind === 'point') point += r.amt; else if (r.kind === 'perk') perk += r.amt; else total += r.amt; }
  let capped = false;
  const tc = Number(cs.totalCap) || 0;
  if (tc > 0) {
    if (total > tc) { total = tc; capped = true; }
    if (point > tc) { point = tc; capped = true; }
  }
  return { total, point, perk, rows, capped };
}

// 입력 화면용: 내용·분류로 맞는 혜택 이름 추측
export function guessBenefit(card, r) {
  const cs = card.card || {};
  if (benefitExcluded(cs, r)) return null;
  for (const b of cs.benefits || []) {
    if (b.base || b.type === 'monthly' || !benefitOn(b, cs)) continue;
    if (!(b.cats || []).length && !String(b.keywords || '').trim()) continue;
    if (benefitMatches(b, r)) return b.name;
  }
  return null;
}
// 입력 화면용: 그 날짜가 속한 기간의 혜택 사용 현황 (수정 중인 기록은 빼고)
export function benefitStatus(list, card, date, excludeId) {
  const cs = card.card || {};
  const sd = cs.perfStartDay || 1;
  const per = periodOf(date, sd);
  const prevPerf = cardPerformance(list, card, prevPeriod(per, sd)).total;
  const res = calcBenefits(excludeId ? list.filter(r => r.id !== excludeId) : list, card, per, prevPerf);
  return { per, prevPerf, rows: res.rows };
}

export function nextPayDate(payDay, from = todayStr()) {
  const pd = Number(payDay);
  if (!pd) return null;
  const d = parseDate(from);
  let y = d.getFullYear(), m = d.getMonth() + 1;
  const make = (yy, mm) => `${yy}-${pad(mm)}-${pad(Math.min(pd, daysIn(yy, mm)))}`;
  let s = make(y, m);
  if (s < from) { m++; if (m > 12) { m = 1; y++; } s = make(y, m); }
  return s;
}

// ---------- 날짜 문자열 해석 (엑셀 가져오기용) ----------
export function excelSerialToStr(serial) {
  // 1900 날짜 체계 (Excel), 1899-12-30 기준
  const ms = Math.round((serial - 25569) * 86400 * 1000);
  const d = new Date(ms);
  const y = d.getUTCFullYear(), mo = d.getUTCMonth() + 1, da = d.getUTCDate();
  const hh = d.getUTCHours(), mi = d.getUTCMinutes();
  const date = `${y}-${pad(mo)}-${pad(da)}`;
  const hasTime = Math.abs(serial % 1) > 1e-7;
  return hasTime ? `${date} ${pad(hh)}:${pad(mi)}` : date;
}
export function parseDateCell(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return v > 20000 && v < 80000 ? excelSerialToStr(v) : null;
  if (v instanceof Date) return `${ymd(v)} ${pad(v.getHours())}:${pad(v.getMinutes())}`;
  const s = String(v).trim();
  let m = s.match(/(\d{4})\s*[.\-/년]\s*(\d{1,2})\s*[.\-/월]\s*(\d{1,2})/);
  let y, mo, d;
  if (m) { y = +m[1]; mo = +m[2]; d = +m[3]; }
  else {
    m = s.match(/^(\d{2})[.\-/](\d{1,2})[.\-/](\d{1,2})/);
    if (m) { y = 2000 + +m[1]; mo = +m[2]; d = +m[3]; }
    else {
      m = s.match(/^(\d{4})(\d{2})(\d{2})/);
      if (!m) return null;
      y = +m[1]; mo = +m[2]; d = +m[3];
    }
  }
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const tm = s.slice(m.index + m[0].length).match(/(\d{1,2}):(\d{2})/);
  const date = `${y}-${pad(mo)}-${pad(d)}`;
  return tm ? `${date} ${pad(+tm[1])}:${tm[2]}` : date;
}
export function parseAmountCell(v) {
  if (v == null || v === '') return NaN;
  if (typeof v === 'number') return Math.round(v);
  const s = String(v).replace(/[,원\s]/g, '');
  const neg = /^\(.*\)$/.test(s) || s.startsWith('-');
  const n = parseFloat(s.replace(/[^\d.]/g, ''));
  return Number.isFinite(n) ? Math.round(neg ? -n : n) : NaN;
}

// ---------- 편한가계부 엑셀 → 거래 ----------
// rows: 첫 줄이 머리글인 2차원 배열
export function parsePyeonRows(rows) {
  const head = rows[0].map(x => String(x ?? '').trim());
  const col = name => head.indexOf(name);
  const ci = { t: col('기간'), a: col('자산'), c: col('분류'), sc: col('소분류'), m: col('내용'), amt: col('KRW'), k: col('수입/지출'), tag: col('태그'), x: col('추가입력') };
  if (ci.t < 0 || ci.a < 0 || ci.amt < 0 || ci.k < 0) throw new Error('편한가계부 엑셀 형식이 아니에요 (기간·자산·KRW·수입/지출 열이 필요해요)');
  const out = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    if (!r || r.length === 0) continue;
    const t = parseDateCell(r[ci.t]);
    const amt = parseAmountCell(r[ci.amt]);
    const g = String(r[ci.k] ?? '').trim();
    if (!t || !Number.isFinite(amt) || !g) continue;
    if (g === '이체입금') continue;
    const asset = String(r[ci.a] ?? '').trim();
    const cat = String(r[ci.c] ?? '').trim();
    const sub = ci.sc >= 0 ? String(r[ci.sc] ?? '').trim() : '';
    const memo = String(r[ci.m] ?? '').trim();
    const tags = ci.tag >= 0 && r[ci.tag] ? String(r[ci.tag]).split(',').map(x => x.trim()).filter(Boolean) : null;
    const x = ci.x >= 0 && r[ci.x] != null && String(r[ci.x]).trim() ? String(r[ci.x]).trim() : null;
    const o = { t: t.length === 10 ? `${t} 00:00` : t, amt, assetName: asset, m: memo };
    if (g === '이체출금') { o.k = 't'; o.toName = cat; }
    else if (g === '지출') { o.k = 'e'; o.c = cat || '기타'; }
    else if (g === '수입') { o.k = 'i'; o.c = cat || '기타'; }
    else continue;
    if (sub && o.k !== 't') o.m = memo ? memo : sub;
    if (tags && tags.length) o.tags = tags;
    if (x) o.x = x;
    out.push(o);
  }
  return out;
}

export function guessAssetType(name) {
  if (/체크/.test(name)) return 'check';
  if (/카드|card/i.test(name)) return 'credit';
  if (/은행|뱅크|bank|통장/i.test(name)) return 'bank';
  if (/현금|지갑/.test(name)) return 'cash';
  if (/페이|pay/i.test(name)) return 'pay';
  if (/증권|투자|주식/.test(name)) return 'invest';
  if (/대출|마이너스/.test(name)) return 'loan';
  return 'etc';
}

// 같은 거래가 이미 있는지 (분 단위 시각·금액·자산·종류)
export function dupKey(r) {
  return [r.t.slice(0, 16), r.k, r.amt, r.a, r.to || ''].join('|');
}
export function dupKeyDay(r) {
  return [r.t.slice(0, 10), r.k, r.amt, r.a].join('|');
}

// 월별 문서로 나누기
export function groupByMonth(list) {
  const m = new Map();
  for (const r of list) {
    const k = r.t.slice(0, 7);
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(r);
  }
  return m;
}

// 메모 → 최근 분류/자산 추천
export function buildMemoIndex(listDesc) {
  const m = new Map();
  for (const r of listDesc) {
    if (!r.m || r.k === 'adj') continue;
    const key = r.m.trim();
    if (!m.has(key)) m.set(key, { k: r.k, c: r.c, a: r.a, to: r.to });
  }
  return m;
}

// 내용 자동완성용: 내용별 횟수·최근 기록 (listDesc = 최신순)
export function buildMemoStats(listDesc) {
  const m = new Map();
  for (const r of listDesc) {
    if (!r.m || r.k === 'adj') continue;
    const key = r.m.trim();
    if (!key) continue;
    const o = m.get(key);
    if (o) { o.n++; continue; }
    m.set(key, { m: key, n: 1, t: r.t, k: r.k, c: r.c, a: r.a, to: r.to, amt: r.amt });
  }
  return [...m.values()];
}
export function suggestMemos(stats, q, kind, limit = 6) {
  q = String(q || '').trim().toLowerCase();
  if (!q) return [];
  const out = [];
  for (const o of stats) {
    if (kind && o.k !== kind) continue;
    const low = o.m.toLowerCase();
    if (low === q) continue;
    const pos = low.indexOf(q);
    if (pos < 0) continue;
    out.push({ o, pre: pos === 0 ? 1 : 0 });
  }
  // 앞글자가 맞는 것 먼저, 그다음 최근에 쓴 순
  out.sort((x, y) => (y.pre - x.pre) || (x.o.t < y.o.t ? 1 : x.o.t > y.o.t ? -1 : 0));
  return out.slice(0, limit).map(x => x.o);
}

export function toCSV(list, assetName) {
  const q = s => `"${String(s ?? '').replace(/"/g, '""')}"`;
  const lines = [['일시', '구분', '금액', '자산', '받는자산', '분류', '내용', '태그', '메모'].map(q).join(',')];
  for (const r of list) {
    lines.push([r.t, KIND[r.k], r.amt, assetName(r.a), r.to ? assetName(r.to) : '', r.c || '', r.m || '', (r.tags || []).join(' '), r.x || ''].map(q).join(','));
  }
  return '\uFEFF' + lines.join('\r\n');
}

// 분류 색 (이름 기반 고정 색)
export function catColor(name) {
  let h = 0;
  for (const ch of String(name || '')) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  const hues = [8, 28, 45, 95, 150, 175, 200, 220, 245, 270, 300, 330];
  return `hsl(${hues[h % hues.length]} 62% 52%)`;
}

// ---------- 카드값 결제 주기 ----------
// 결제일 P에 나가는 금액 = 이용 기간 시작일 S 기준으로, P 직전에 끝난 기간의 사용액
export function billPeriodFor(payDate, startDay = 1) {
  return prevPeriod(periodOf(payDate, startDay), startDay);
}

// 지난 1년 카드값 결제(이체) 날짜 중 가장 많은 날
export function inferPayDay(list, cardId, today = todayStr()) {
  const from = ymd(new Date(parseDate(today).getTime() - 365 * 86400000));
  const cnt = new Map();
  for (const r of list) {
    if (r.k !== 't' || r.to !== cardId || r.amt <= 0) continue;
    const d = r.t.slice(0, 10);
    if (d < from || d > today) continue;
    const day = +d.slice(8, 10);
    cnt.set(day, (cnt.get(day) || 0) + 1);
  }
  let best = null, bc = 0;
  for (const [day, c] of cnt) if (c > bc || (c === bc && day < best)) { best = day; bc = c; }
  return best;
}

// 기간 안의 카드 사용액 (선결제 태그는 이미 낸 돈이라 뺌)
export function cardUsage(list, cardId, period) {
  let s = 0;
  for (const r of list) {
    if (r.k !== 'e' || r.a !== cardId) continue;
    const d = r.t.slice(0, 10);
    if (d < period[0] || d > period[1]) continue;
    if (r.tags && r.tags.includes('선결제')) continue;
    s += r.amt;
  }
  return s;
}

// 카드 한 장의 결제 전 금액: 확정됐지만 아직 안 나간 것(pending) + 지금 쓰는 중(current)
export function cardBills(list, card, today = todayStr()) {
  const cs = card.card || {};
  const payDay = Number(cs.payDay) || inferPayDay(list, card.id, today);
  if (!payDay) return null;
  const S = Number(cs.billStartDay) || 1;
  const cur = periodOf(today, S);                 // 지금 쓰는 중인 기간
  const prev = prevPeriod(cur, S);                // 직전에 끝난 기간
  const payOf = p => {                            // 기간 p의 결제일: 기간이 끝난 뒤 처음 오는 결제일
    const next = new Date(parseDate(p[1]).getTime() + 86400000);
    return nextPayDate(payDay, ymd(next));
  };
  const prevPay = payOf(prev);
  // 직전 기간 끝난 뒤 오늘까지 그 카드로 결제(이체)한 게 있으면 낸 것으로 봄
  const paidAfter = list.some(r => r.k === 't' && r.to === card.id && r.amt > 0 && r.t.slice(0, 10) > prev[1] && r.t.slice(0, 10) <= today);
  const pending = paidAfter ? null : { period: prev, payDate: prevPay, amt: cardUsage(list, card.id, prev), overdue: prevPay < today };
  const current = { period: cur, payDate: payOf(cur), amt: cardUsage(list, card.id, cur) };
  return { payDay, inferred: !Number(cs.payDay), pending: pending && pending.amt !== 0 ? pending : null, current };
}

// 통장 기준(현금 흐름): 수입 − (신용카드 말고 쓴 돈 + 그 달에 낸 카드값)
export function cashFlow(list, assets, from, to, exclude) {
  const credit = new Set(assets.filter(a => a.type === 'credit').map(a => a.id));
  let inc = 0, spend = 0, cardPay = 0;
  for (const r of list) {
    const d = r.t.slice(0, 10);
    if (d < from || d > to) continue;
    if (r.k === 't') {
      if (credit.has(r.to) && !credit.has(r.a)) cardPay += r.amt;
      continue;
    }
    if (!isCounted(r, exclude)) continue;
    if (r.k === 'i') inc += r.amt;
    else if (r.k === 'e' && !credit.has(r.a)) spend += r.amt;
  }
  return { inc, spend, cardPay, out: spend + cardPay, net: inc - spend - cardPay };
}

// 그 카드값을 마지막으로 낸 계좌
export function lastPayAccount(list, cardId) {
  let best = null;
  for (const r of list) if (r.k === 't' && r.to === cardId && (!best || r.t > best.t)) best = r;
  return best ? best.a : null;
}

// ---------- 월별 / 주별 ----------
// 그 달을 포함하는 주(일~토) 목록, 최신 주가 먼저
export function weeksOfMonth(ym) {
  const y = +ym.slice(0, 4), m = +ym.slice(5, 7);
  const first = new Date(y, m - 1, 1);
  const last = new Date(y, m - 1, daysIn(y, m));
  const start = new Date(first);
  start.setDate(start.getDate() - start.getDay());
  const out = [];
  for (let d = new Date(start); d <= last; d.setDate(d.getDate() + 7)) {
    const e = new Date(d); e.setDate(e.getDate() + 6);
    out.push([ymd(d), ymd(e)]);
  }
  return out.reverse();
}

// 내용별 모아보기
export function byMemo(list, from, to, kind, exclude) {
  const m = new Map();
  for (const r of list) {
    if (r.k !== kind) continue;
    const d = r.t.slice(0, 10);
    if (d < from || d > to) continue;
    if (!isCounted(r, exclude)) continue;
    const key = (r.m || '').trim() || `(${r.c || '내용 없음'})`;
    const o = m.get(key) || { key, cnt: 0, amt: 0 };
    o.cnt++; o.amt += r.amt;
    m.set(key, o);
  }
  return [...m.values()];
}

// ---------- 빠른 입력 / 붙여넣기 ----------
function toNumber(s) {
  const t = String(s).replace(/,/g, '');
  let m = t.match(/^(\d+(?:\.\d+)?)만(?:\s*(\d+)천)?$/);
  if (m) return Math.round(parseFloat(m[1]) * 10000 + (m[2] ? +m[2] * 1000 : 0));
  m = t.match(/^(\d+(?:\.\d+)?)천$/);
  if (m) return Math.round(parseFloat(m[1]) * 1000);
  m = t.match(/^\d+$/);
  return m ? +t : NaN;
}
// "커피 4,000원", "점심 김밥 8500", "택시 1.2만" → { m, amt }
export function parseQuickText(text) {
  const s = String(text || '').trim();
  if (!s) return null;
  const re = /(-?)(\d[\d,]*(?:\.\d+)?(?:만(?:\s*\d+천)?|천)?)\s*원?/g;
  let best = null, mm;
  while ((mm = re.exec(s))) {
    const v = toNumber(mm[2]);
    if (!Number.isFinite(v) || v === 0) continue;
    if (!best || mm.index >= best.index) best = { index: mm.index, len: mm[0].length, v: mm[1] ? -v : v };
  }
  if (!best) return { m: s, amt: null };
  const memo = (s.slice(0, best.index) + ' ' + s.slice(best.index + best.len)).replace(/\s+/g, ' ').trim();
  return { m: memo, amt: best.v };
}

// 카드 승인 문자·알림 → { amt, t, m, card, cancel }
export function parseNotification(text, today = todayStr()) {
  const s = String(text || '').replace(/\[Web발신\]/g, ' ').replace(/\r/g, '');
  if (!s.trim()) return null;
  const lines = s.split('\n').map(x => x.trim()).filter(Boolean);
  const flat = lines.join(' ');
  const cancel = /취소|승인취소/.test(flat);
  // 금액: "원"이 붙은 숫자 중 누적·잔액·한도가 아닌 첫 번째
  let amt = null;
  const amtRe = /(누적|잔액|한도|포인트|적립)?[^\d\n]{0,3}(\d{1,3}(?:,\d{3})+|\d+)\s*원/g;
  let m;
  while ((m = amtRe.exec(flat))) {
    if (m[1]) continue;
    amt = +m[2].replace(/,/g, '');
    if (amt) break;
  }
  // 날짜·시각
  let date = today, time = '';
  const dm = flat.match(/(\d{1,2})[/.월]\s*(\d{1,2})일?/);
  if (dm) {
    const y = +today.slice(0, 4), mo = +dm[1], d = +dm[2];
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
      let yy = y;
      if (`${y}-${pad(mo)}-${pad(d)}` > today) yy = y - 1;
      date = `${yy}-${pad(mo)}-${pad(d)}`;
    }
  }
  const tm = flat.match(/(\d{1,2}):(\d{2})/);
  if (tm) time = `${pad(+tm[1])}:${tm[2]}`;
  // 가맹점: 시각 뒤 글자, 없으면 마지막 줄
  let memo = '';
  if (tm) {
    const after = flat.slice(flat.indexOf(tm[0]) + tm[0].length).replace(/누적.*$|잔액.*$/, '').trim();
    memo = after.split(/\s{2,}/)[0].trim();
  }
  if (!memo && lines.length) memo = lines[lines.length - 1];
  memo = memo.replace(/(\d{1,3}(?:,\d{3})+|\d+)\s*원/g, '').replace(/일시불|할부|\d+개월|승인|체크|신용/g, '').replace(/\s+/g, ' ').trim();
  const card = (flat.match(/(삼성|현대|신한|국민|KB|롯데|우리|하나|비씨|BC|농협|NH|씨티|카카오|토스|네이버)/i) || [])[1] || '';
  return { amt: amt == null ? null : (cancel ? -amt : amt), t: time ? `${date} ${time}` : date, m: memo, card, cancel };
}

// 기간별 자산 유형 지출 (요약용)
export function spendByAssetType(list, assets, from, to, exclude) {
  const amap = new Map(assets.map(a => [a.id, a]));
  const out = { cashbank: 0, credit: 0, check: 0, pay: 0, etc: 0 };
  for (const r of list) {
    if (r.k !== 'e') continue;
    const d = r.t.slice(0, 10);
    if (d < from || d > to) continue;
    if (!isCounted(r, exclude)) continue;
    const t = (amap.get(r.a) || {}).type;
    const key = t === 'cash' || t === 'bank' ? 'cashbank' : t === 'credit' ? 'credit' : t === 'check' ? 'check' : t === 'pay' ? 'pay' : 'etc';
    out[key] += r.amt;
  }
  return out;
}

// ---------------- 카드사 앱 이용내역 캡처(글자 인식) 읽기 ----------------
// 삼성·현대·KB·신한 앱 목록 모양을 읽어 [{date, time, merchant, amt, card, cancel, foreign}] 로 돌려줌
const CL_NOISE = /^(카드이용내역|카드이용내역\(매출전표\)|최근 이용 내역|이용내역 조회|이용수단|KB국민카드 전체.*|분할납부.*|닫기|신한 슈퍼SOL.*|이용내역 확인할 수 있어요!?|LINK|오늘|어제|전표미매입|매출전표 접수.*|자동납부|포인트사용|SOL페이|신한슈퍼SOL|미국|일본|해외|LTE|5G|Wi-?Fi|[<>‹›×✕]|\d{1,2}월\s*▾?|.*더보기.*|검색|필터|전체|일시불|할부|신용|체크)$/i;
const CL_NOISE_PART = /^(·|\||ㅣ)\s*/;
// 이미지 글자 인식(Tesseract) 결과를 아이폰 글자 인식 결과처럼 다듬음
const OCR_KEEP = /^(CU|GS|KB|SK|KT|LG|NH|BC|S|H)$/i;
export function normalizeOcrText(text) {
  return String(text || '').replace(/\r/g, '').split('\n').map(L => {
    L = L.replace(/[ㆍ•∙・]/g, '·').replace(/\s+/g, ' ').trim();
    if (!L) return '';
    if (/\b(LTE|5G|Wi-?Fi)\b/i.test(L) || (/^</.test(L) && !/\d\s?[원&!¢]?\s*$/.test(L))) return '';                      // 상태바·뒤로가기 줄
    if (L === '=====') return L;                                                           // 이미지 사이 구분
    if (/[=“”"『』】【]/.test(L) && !/[가-힣]{2}/.test(L)) return '';                       // 잘린 줄 조각
    if (/^[^가-힣A-Z0-9]*$/.test(L) || /^\[?[a-z]{1,3}\]?$/.test(L)) return '';         // 아이콘 조각
    L = L.replace(/^[<\[|\\]+(?=[가-힣A-Za-z])/, '');
    L = L.replace(/^(\d{1,2}:\d{2})\s?[-–~]\s?/, '$1 · ').replace(/(\d{1,2}:\d{2})\s[-–]\s/, '$1 · ');   // 시각 - 카드 → 시각 · 카드
    L = L.replace(/가카오/g, '카카오');
    if (/^\d{1,2}:\d{2}/.test(L)) L = L.replace(/\s(?=(일시불|할부))/, ' · ');
    L = L.replace(/(\d{4}\.\d{2}\.\d{2})(\d{1,2}:\d{2})/, '$1 $2');           // 2026.12.2109:31 → 날짜 시각 띄움
    L = L.replace(/^(\d{1,2})\.?\s?(\d{1,2})\s?\([^)]{0,3}\)\s*(?:[·.]\s*(오늘|어제))?.*$/, (m, mo, d, w) => `${+mo}. ${+d}(월)${w ? ' · ' + w : ''}`); // 12. 21(2) · 어제
    L = L.replace(/카카오\s?[ㅜㅠ7T]/g, '카카오T');
    L = L.replace(/현대카드\s?\S{3,6}\s?(?=Edi|6[0Oo]1)/g, '현대카드ZERO ').replace(/ZERO\s?(?:6[ㄷ]?[0Oo]1[0-9]{3,4}|Edit\S*|\S{4,10}?2)\s?\(/g, 'ZERO Edition2(');
    L = L.replace(/(\d{1,3}(?:,\d{3})+)\s?[&!¢8%원]?\s*$/, (m, n) => /[가-힣A-Za-z)]/.test(L.slice(0, L.length - m.length)) || /^\s*$/.test(L.slice(0, L.length - m.length)) ? `${n}원` : m); // 금액 끝 글자 깨짐
    // 금액이 붙은 가맹점 줄: 앞의 아이콘 조각(=, G, BF, 5, — 등)과 끝의 배지(N, 띠, 미) 떼기
    const am = L.match(/^(.*?\S)\s+(-?\d{1,3}(?:,\d{3})+|-?\d+)\s?원$/);
    if (am) {
      let name = am[1];
      for (let k = 0; k < 3; k++) {
        const t = name.match(/^(\S{1,3})\s+(.+)$/);
        if (!t || OCR_KEEP.test(t[1]) || /^\(주\)$/.test(t[1])) break;
        if (/^[^가-힣A-Za-z0-9]+$/.test(t[1]) || /^[A-Za-z0-9=\]\[|\\.]{1,2}$/.test(t[1]) || /^[가-힣]$/.test(t[1])) name = t[2]; else break;
      }
      name = name.replace(/\s+\S$/, '');
      L = `${name} ${am[2]}원`;
    }
    return L;
  }).filter(Boolean).join('\n');
}
// 글자 인식으로 깨진 가게 이름을 예전에 쓴 이름 중 가장 비슷한 것으로 바로잡음
const ocrNorm = s => String(s || '').toLowerCase().replace(/\(주\)|㈜|주식회사/g, '').replace(/[\s()\[\]{}·.,\-_*~'"`!?:;|/\\<>]/g, '');
function editDist(a, b) {
  const m = a.length, n = b.length;
  if (!m) return n; if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j), cur = new Array(n + 1);
  for (let i = 1; i <= m; i++) {
    cur[0] = i;
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    [prev, cur] = [cur, prev];
  }
  return prev[n];
}
export function fixOcrName(name, cands) {
  const q = ocrNorm(name);
  if (q.length < 3) return name;
  let best = null, bestS = 0, second = 0;
  for (const c of cands) {
    const k = ocrNorm(c);
    if (k.length < 2) continue;
    if (k === q) return c;
    if (Math.abs(k.length - q.length) > Math.max(2, Math.round(q.length * 0.4))) continue;
    let sc = 1 - editDist(q, k) / Math.max(q.length, k.length);
    if ((q.length >= 4 || Math.abs(k.length - q.length) <= 2) && q.length >= 3 && (k.includes(q) || q.includes(k))) sc = Math.max(sc, 0.8);
    if (sc > bestS) { if (!best || ocrNorm(best) !== k) second = bestS; best = c; bestS = sc; }
    else if (sc > second && ocrNorm(best) !== k) second = sc;
  }
  const need = q.length <= 4 ? 0.74 : 0.6;
  return best && bestS >= need && bestS - second >= 0.08 ? best : name;
}
export function parseCardList(text, today = todayStr()) {
  const raw = String(text || '').replace(/\r/g, '').split('\n').map(x => x.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const out = [];
  let curDate = null, cur = null;
  const yearFor = (mo, d) => {
    const y = +today.slice(0, 4);
    return `${y}-${pad(mo)}-${pad(d)}` > today ? y - 1 : y;
  };
  const push = () => {
    if (cur && cur.merchant && cur.amt != null) out.push(cur);
    cur = null;
  };
  const amtOnly = /^(-?\d{1,3}(?:,\d{3})+|-?\d+)\s?원$/;
  const tailAmt = /^(.*\S)\s+(-?\d{1,3}(?:,\d{3})+|-?\d+)\s?원$/;
  const fullDate = /(20\d{2}|\d{2})\.\s?(\d{1,2})\.\s?(\d{1,2})\.?/;
  const timeRe = /(?:^|\s)(\d{1,2}):(\d{2})(?!\d)/;
  for (let L of raw) {
    if (L === '=====') { push(); curDate = null; continue; } // 캡처 이미지 경계
    // 머리줄 날짜: "12월 20일 일요일", "12월21일", "12. 22(화) · 오늘"
    let m = L.match(/^(\d{1,2})월\s?(\d{1,2})일(\s?[월화수목금토일]요일)?$/) || L.match(/^(\d{1,2})\.\s?(\d{1,2})\s?\([월화수목금토일]\)(\s?[·ㆍ]\s?(오늘|어제))?$/);
    if (m) { push(); curDate = `${yearFor(+m[1], +m[2])}-${pad(+m[1])}-${pad(+m[2])}`; continue; }
    if (/^거래\s?취소$|^취소$|승인취소/.test(L)) { if (cur) cur.cancel = true; else if (out.length) out[out.length - 1].cancel = true; continue; }
    if (/^-?[\d,.]+\s?(USD|JPY|EUR|CNY|VND|GBP)$/i.test(L)) { if (cur) cur.foreign = L; continue; }
    if (amtOnly.test(L)) {
      const v = +L.replace(/[^\d-]/g, '');
      if (cur && cur.merchant && cur.amt == null) cur.amt = v; // 가맹점 다음 금액
      continue; // 가맹점 없는 금액(기간 합계 등)은 버림
    }
    // 시각·날짜가 있는 줄 (메타)
    const fd = L.match(fullDate), tm = L.match(timeRe);
    const metaish = /일시불|할부|신용|체크|본인|가족|\||·|ㅣ/.test(L);
    if ((fd || tm) && (metaish || fd) && !/^\d{1,2}:\d{2}$/.test(L)) {
      if (!cur) cur = { _date: curDate };
      if (fd) { const y = fd[1].length === 2 ? 2000 + +fd[1] : +fd[1]; cur.date = `${y}-${pad(+fd[2])}-${pad(+fd[3])}`; }
      if (tm) cur.time = `${pad(+tm[1])}:${tm[2]}`;
      // 카드 이름 조각: 시각 뒤 '·' 로 나뉜 조각 중 카드처럼 보이는 것
      const parts = L.split(/\s*[·|ㅣ]\s*/).map(x => x.trim()).filter(Boolean);
      const cardPart = parts.find(x => /카드|ZERO|Edition|네이버|본인\s?\d|가족|체크카|\(\d{3,4}\*?\)/i.test(x) && !/일시불|할부/.test(x));
      if (cardPart) cur.card = cardPart;
      cur.meta = true;
      continue;
    }
    if (/^\d{1,2}:\d{2}$/.test(L) || /^\d{1,3}%?$/.test(L)) continue; // 상태바 시각·배지 숫자
    if (CL_NOISE.test(L)) continue;
    if (/\d\s*~\s*\d|~\s*\d{1,2}월/.test(L)) continue; // 기간 표시 (12월 1일 ~ 12월 22일)
    // 줄바꿈으로 잘린 영문 가맹점 뒷부분 (ANTHROPIC* CLAUDE S / UB)
    if (cur && cur.merchant && !cur.meta && /^[A-Z0-9*.]{1,4}$/.test(L)) { cur.merchant += L; continue; }
    // 카드 이름만 있는 줄 (KB: "KB 모두의카드 체크카드(7005)")
    if (/카드.*\(\d{3,4}\*?\)$|체크카\(\d{3,4}\)/.test(L) && cur && cur.merchant) { cur.card = L; continue; }
    if (CL_NOISE_PART.test(L)) {
      const rest = L.replace(CL_NOISE_PART, '');
      if (/^(자동납부|포인트사용|SOL페이|신한슈퍼SOL)/.test(rest)) continue;
    }
    // 가맹점 (끝에 금액이 붙어 있으면 나눔)
    let name = L, amt = null;
    const ta = L.match(tailAmt);
    if (ta) { name = ta[1]; amt = +ta[2].replace(/,/g, ''); }
    name = name.replace(/\s+\[?N\]?$/, '').replace(/\s*[|·]\s*$/, '').trim();
    if (!/[가-힣A-Za-z]/.test(name)) continue;
    if (cur && cur.merchant && !cur.meta && cur.amt == null && !ta) { cur.merchant += (/[A-Za-z]$/.test(cur.merchant) && /^[A-Za-z]/.test(name) ? '' : ' ') + name; continue; }
    if (cur && cur.merchant) push();
    if (!cur) cur = { _date: curDate };
    if (!cur.merchant) cur.merchant = name; else { push(); cur = { merchant: name, _date: curDate }; }
    if (amt != null && cur.amt == null) cur.amt = amt;
    // 이미 금액만 먼저 읽힌 경우(cur.amt) 그대로 둠
  }
  push();
  return out.map(e => ({
    date: e.date || e._date || today,
    time: e.time || null,
    merchant: e.merchant.replace(/_\d+$/, '').replace(/\s{2,}/g, ' ').trim(),
    rawMerchant: e.merchant,
    amt: e.amt,
    card: e.card || '',
    cancel: !!e.cancel,
    foreign: e.foreign || '',
  }));
}

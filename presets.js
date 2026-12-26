// 카드 혜택 미리 채우기 목록
// 새 카드는 여기에 하나씩 추가하면 카드 설정의 '혜택 불러오기'에 나타나요.
//
// 혜택 항목(benefits) 필드
//   name        이름
//   kind        'discount'(할인, 기본) | 'point'(적립) | 'perk'(쿠폰·멤버십 같은 기타 혜택)
//   type        'rate'(% 할인/적립) | 'fixed'(건당 정액) | 'monthly'(조건만 맞으면 매달 고정)
//   value       % 또는 원
//   cap         월 한도(원), capTiers 가 있으면 그쪽이 우선 [{ p: 전월실적, v: 한도 }, ...]
//   maxCount    월 횟수, countTiers 가 있으면 그쪽이 우선
//   minPerf     필요한 전월실적
//   minAmt      건당 최소 금액
//   cats        해당 분류, keywords 해당 내용(쉼표), exKeywords 빼는 내용(쉼표)
//   base        true 면 '나머지 전부' (다른 혜택에 해당하지 않은 건만)
//   group/choice  옵션형 혜택: 카드 설정에서 고른 값(choices[group])이 choice 일 때만 적용
// 카드 단위 필드: goals(실적 구간), exCats(혜택 계산에서 빼는 분류), totalCap(모든 혜택 합계 월 한도),
//   groups(옵션 고르기 목록), choices(기본 선택)

const SS_COUNT = [{ p: 300000, v: 1 }, { p: 600000, v: 2 }, { p: 900000, v: 3 }];
const SS_TIER = [{ p: 300000, v: 2000 }, { p: 600000, v: 4000 }, { p: 900000, v: 6000 }]; // Firebase는 목록 안 목록을 못 저장해서 {p,v} 모양
const COFFEE = '스타벅스, 투썸, 카페베네, 탐앤탐스, 커피빈, 엔제리너스, 할리스, 파스쿠찌, 아티제, 폴바셋, 폴 바셋';
const CVS = 'CU, GS25, 세븐일레븐, 이마트24, 미니스톱, 편의점';
const DELIVERY = '쿠팡이츠, 배민, 배달의민족, 요기요';
const ONLINE = '쿠팡, G마켓, 지마켓, 11번가, 옥션, 위메프, 티몬, SSG, 쓱닷컴, 롯데온, GSSHOP, 마켓컬리, 컬리';
const MOVIE = 'CGV, 메가박스, 롯데시네마';
const MOBILE_BILL = '핸드폰 요금, 휴대폰 요금, 이동통신';
// 카드사들이 공통으로 전월실적에서 빼는 것 (후보로 보여주고 확인받음)
const GEN_RULES = [
  { reason: '상품권 구매', cats: ['상품권'], keywords: '상품권, 컬쳐랜드, 해피머니, 북앤라이프' },
  { reason: '선불·교통카드 충전', keywords: '충전, 티머니, 기후동행, 선불카드', exKeywords: '전기차, 충전기, 충전케이블, 충전식, 보조배터리, 무선충전' },
  { reason: '할부 (무이자할부면 실적 제외)', cats: ['할부금'], inst: true },
];

export const CARD_PRESETS = [
  {
    id: 'samsung2v3',
    rev: 5, // 2: 피자 2만원↑, 3: 대상점 맞춤, 4: 다이소·쏘카 1만원↑, 5: 실적 제외(할인받은 % 할인 결제·상품권·충전·무이자할부)
    name: '삼성카드 2 V3',
    match: ['삼성카드 2', '삼성카드2', '삼성'],
    note: '전월 30만원 이상. 한도는 전월실적 30만/60만/90만원 구간별 2천/4천/6천원. 결제일 할인. 할인끼리 중복 안 됨.',
    goals: [300000, 600000, 900000],
    exCats: ['상품권'],
    exKeywords: '티머니, 기후동행, 선불카드, 상품권',
    exNote: '무이자할부, 다이어트할부, 모바일 티머니, 선불카드 충전, 상품권 구매는 할인 제외',
    perfNote: '% 할인을 받은 결제, 무이자할부, 선불카드 구매·충전, 상품권 구매는 실적에서 빠져요. (영화·피자 같은 정액 할인 결제는 실적에 들어가요)',
    perfRules: GEN_RULES,
    groups: [
      { id: 'opt', label: '라이프스타일 옵션서비스', options: [
        { v: '1', label: '옵션 1 · 편의점·배달앱 / 온라인쇼핑몰·슈퍼마켓' },
        { v: '2', label: '옵션 2 · 온라인쇼핑몰·트렌디패션 / 헬스&뷰티·제과점' },
      ] },
      { id: 'pick', label: '나의 선택할인', options: [
        { v: 'oil', label: '주유' },
        { v: 'pizza', label: '피자전문점' },
        { v: 'living', label: '생활잡화' },
        { v: 'carshare', label: '카셰어링' },
      ] },
    ],
    choices: { opt: '1', pick: 'pizza' },
    benefits: [
      { name: '대중교통·택시 10%', type: 'rate', perfEx: true, value: 10, capTiers: SS_TIER, minPerf: 300000,
        keywords: '택시, 버스, 지하철, 후불교통', desc: '버스, 지하철, 택시' },
      { name: '이동통신 10%', type: 'rate', perfEx: true, value: 10, capTiers: SS_TIER, minPerf: 300000,
        keywords: MOBILE_BILL, desc: 'SKT, KT, LG U+ 이동통신요금 자동납부' },
      { name: '커피전문점 10%', type: 'rate', perfEx: true, value: 10, cap: 5000, minPerf: 300000,
        keywords: COFFEE, desc: '스타벅스, 투썸플레이스, 카페베네, 탐앤탐스, 커피빈, 엔제리너스, 할리스커피, 파스쿠찌, 아티제, 폴 바셋 (오프라인, 스타벅스 사이렌 오더 포함)' },
      { name: '편의점·배달앱 5%', type: 'rate', perfEx: true, value: 5, capTiers: SS_TIER, minPerf: 300000, group: 'opt', choice: '1',
        keywords: 'CU, GS25, 세븐일레븐, 미니스톱, 배달의민족, 배민, 요기요, 쿠팡이츠',
        desc: '편의점: CU, GS25, 세븐일레븐, 미니스톱 (오프라인) · 배달앱: 배달의민족, 요기요, 쿠팡이츠 (앱·홈페이지 결제)' },
      { name: '온라인쇼핑몰·슈퍼마켓 5%', type: 'rate', perfEx: true, value: 5, capTiers: SS_TIER, minPerf: 300000, group: 'opt', choice: '1',
        keywords: '삼성카드 쇼핑, G마켓, 지마켓, 옥션, 11번가, 인터파크, 쿠팡, 티몬, 위메프, 이마트 에브리데이, 이마트에브리데이, 롯데슈퍼, GS수퍼, GS더프레시, 홈플러스 익스프레스, 홈플러스익스프레스',
        exKeywords: '쿠팡이츠',
        desc: '온라인: 삼성카드 쇼핑, G마켓, 옥션, 11번가, 인터파크, 쿠팡, 티몬, 위메프 · 슈퍼: 이마트 에브리데이, 롯데슈퍼, GS수퍼마켓, 홈플러스 익스프레스 (오프라인)' },
      { name: '온라인쇼핑몰·트렌디패션 5%', type: 'rate', perfEx: true, value: 5, capTiers: SS_TIER, minPerf: 300000, group: 'opt', choice: '2',
        keywords: '삼성카드 쇼핑, G마켓, 지마켓, 옥션, 11번가, 인터파크, 쿠팡, 티몬, 위메프, 유니클로, 자라, ZARA, H&M, 무신사, 탑텐, 스파오', exKeywords: '쿠팡이츠',
        desc: '트렌디패션 대상점은 옵션 2 화면에서 확인 필요' },
      { name: '헬스&뷰티·제과점 5%', type: 'rate', perfEx: true, value: 5, capTiers: SS_TIER, minPerf: 300000, group: 'opt', choice: '2',
        keywords: '올리브영, 롭스, 랄라블라, 파리바게뜨, 뚜레쥬르', desc: '대상점은 옵션 2 화면에서 확인 필요' },
      { name: '주유 2,000원', type: 'fixed', value: 2000, minAmt: 50000, countTiers: SS_COUNT, minPerf: 300000, group: 'pick', choice: 'oil',
        keywords: '주유, SK에너지, GS칼텍스, S-OIL, 현대오일뱅크', exKeywords: 'LPG', desc: '모든 주유소 (LPG충전소 제외), 건당 5만원 이상' },
      { name: '피자전문점 2,000원', type: 'fixed', value: 2000, minAmt: 20000, countTiers: SS_COUNT, minPerf: 300000, group: 'pick', choice: 'pizza',
        keywords: '도미노, 미스터피자, 파파존스', desc: '도미노피자, 미스터피자, 파파존스 (오프라인·공식 홈페이지/앱), 건당 2만원 이상' },
      { name: '생활잡화 2,000원', type: 'fixed', value: 2000, minAmt: 10000, countTiers: SS_COUNT, minPerf: 300000, group: 'pick', choice: 'living',
        keywords: '다이소', desc: '다이소 (오프라인, 임대매장 제외), 건당 1만원 이상' },
      { name: '카셰어링 2,000원', type: 'fixed', value: 2000, minAmt: 10000, countTiers: SS_COUNT, minPerf: 300000, group: 'pick', choice: 'carshare',
        keywords: '쏘카', desc: '쏘카, 건당 1만원 이상' },
      { name: '영화 5,000원', type: 'fixed', value: 5000, maxCount: 1, minAmt: 12000, minPerf: 300000,
        keywords: MOVIE, exKeywords: '포토플레이, 매점, 팝콘', desc: 'CGV, 롯데시네마, 메가박스 티켓 12,000원 이상, 월 1회' },
      { name: '해외 1.5%', type: 'rate', perfEx: true, value: 1.5, keywords: '해외결제, 해외' },
    ],
  },
  {
    id: 'hyundaiZero2P',
    name: '현대카드 ZERO Edition2 (포인트형)',
    match: ['제로', 'ZERO', 'zero'],
    note: '전월실적·한도 없음. M포인트 적립이라 할인 대신 예상 적립으로 보여요.',
    goals: [],
    benefits: [
      { name: '생활 필수 영역 2.5%', kind: 'point', type: 'rate', value: 2.5, cats: ['식비', '회사 점심', '카페', '마트/편의점', '교통/차량'] },
      { name: '그 외 모든 가맹점 1%', kind: 'point', type: 'rate', value: 1, base: true },
    ],
  },
  {
    id: 'naverHyundai1',
    rev: 2,
    perfRules: GEN_RULES,
    name: '네이버 현대카드',
    match: ['네이버'],
    note: '전월 30만원 이상. 네이버페이 포인트 적립.',
    goals: [300000],
    benefits: [
      { name: '네이버플러스 멤버십', kind: 'perk', type: 'monthly', value: 4900, minPerf: 300000 },
      { name: '네이버 쇼핑 5%', kind: 'point', type: 'rate', value: 5, cap: 10000, minPerf: 300000, keywords: '네이버, 스마트스토어', exKeywords: '네이버페이 멤버십, 연회비' },
      { name: '그 외 1%', kind: 'point', type: 'rate', value: 1, minPerf: 300000, base: true },
    ],
  },
  {
    id: 'shinhanMain',
    rev: 4, // 3: 상품권 구매도 실적에 포함, 4: 상품권도 적립 대상 (사용자가 매달 적립 확인)
    perfRules: GEN_RULES.filter(r => r.reason !== '상품권 구매'),
    name: '신한카드 주거래 신용',
    match: ['신한'],
    note: '전월 30만원 이상, 신한은행 결제계좌 기준. 마이신한포인트 월 최대 5만. 상품권도 실적·적립 모두 들어가요.',
    goals: [300000],
    totalCap: 50000,
    benefits: [
      { name: '쇼핑 2%', kind: 'point', type: 'rate', value: 2, minPerf: 300000, keywords: '이마트, 롯데마트, 홈플러스, 백화점, 11번가, G마켓, 지마켓, 옥션, 쿠팡', exKeywords: '쿠팡이츠, 이마트24' },
      { name: '생활 4% (이동통신·버스·지하철·도시가스)', kind: 'point', type: 'rate', value: 4, minPerf: 300000, keywords: `${MOBILE_BILL}, 후불교통, 버스, 지하철, 도시가스` },
      { name: '기본 0.7%', kind: 'point', type: 'rate', value: 0.7, minPerf: 300000, base: true },
    ],
  },
  {
    id: 'kbKpassCheck',
    rev: 2,
    perfRules: GEN_RULES,
    name: 'KB국민 K-패스 체크카드',
    match: ['K패스', 'K-패스', 'k패스'],
    note: '전월 20만원 이상. 포인트리 적립. 정부 K-패스 환급은 따로 들어와서 넣지 않았어요.',
    goals: [200000],
    benefits: [
      { name: '대중교통 10%', kind: 'point', type: 'rate', perfEx: true, value: 10, cap: 2000, minPerf: 200000, keywords: '버스, 지하철, 후불교통' },
      { name: '생활서비스 1% (건당 1만원 이상)', kind: 'point', type: 'rate', value: 1, cap: 4000, minPerf: 200000, minAmt: 10000,
        keywords: `${MOBILE_BILL}, ${COFFEE}, 커피, 약국, ${CVS}, 맥도날드, 버거킹, 롯데리아, KFC, 맘스터치, 서브웨이, ${MOVIE}`, cats: ['카페'] },
    ],
  },
];

export function presetFor(asset) {
  const n = String(asset.name || '');
  if (/엄마|가족/.test(n)) return null; // 가족 카드는 자동으로 채우지 않음 (설정에서 직접 불러오기는 가능)
  for (const p of CARD_PRESETS) if (p.match.some(k => n.includes(k))) return p;
  return null;
}

// 이미 채운 카드에 나중에 고친 조건(건당 최소 금액 등)을 덮어씀. 바뀐 게 있으면 true
export function upgradePresets(cfg) {
  let changed = false;
  for (const a of cfg.assets || []) {
    const cs = a.card;
    if (!cs || !cs.preset) continue;
    const p = CARD_PRESETS.find(x => x.id === cs.preset);
    if (!p || (cs.presetRev || 1) >= (p.rev || 1)) continue;
    const keep = cs.perfRulesCustom ? { perfRules: cs.perfRules, perfRulesCustom: true } : {};
    Object.assign(cs, presetFields(p, cs.choices), keep); // 직접 고친 실적 규칙은 유지
    changed = true;
  }
  return changed;
}
// 카드 설정에 넣을 값 (고른 옵션은 유지)
export function presetFields(p, prevChoices) {
  const clone = v => (v == null ? null : JSON.parse(JSON.stringify(v)));
  const keep = Object.fromEntries(Object.entries(prevChoices || {}).filter(([k, v]) => v && (p.groups || []).some(g => g.id === k)));
  return {
    preset: p.id, presetRev: p.rev || 1,
    goals: [...p.goals], benefits: clone(p.benefits), groups: clone(p.groups),
    choices: p.choices ? { ...p.choices, ...keep } : null,
    exCats: clone(p.exCats), exKeywords: p.exKeywords || null, totalCap: p.totalCap || null,
    perfRules: clone(p.perfRules),
  };
}

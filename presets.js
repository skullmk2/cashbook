// 카드 혜택 미리 채우기 목록
// 새 카드는 여기에 하나씩 추가하면 카드 설정의 '혜택 불러오기'에 나타나요.
//
// 혜택 항목(benefits) 필드
//   name        이름
//   kind        'discount'(할인, 기본) | 'point'(적립) | 'perk'(쿠폰·멤버십 같은 기타 혜택)
//   type        'rate'(% 할인/적립) | 'fixed'(건당 정액) | 'monthly'(조건만 맞으면 매달 고정)
//   value       % 또는 원
//   cap         월 한도(원), capTiers 가 있으면 그쪽이 우선 [[전월실적, 한도], ...]
//   maxCount    월 횟수, countTiers 가 있으면 그쪽이 우선
//   minPerf     필요한 전월실적
//   minAmt      건당 최소 금액
//   cats        해당 분류, keywords 해당 내용(쉼표), exKeywords 빼는 내용(쉼표)
//   base        true 면 '나머지 전부' (다른 혜택에 해당하지 않은 건만)
//   group/choice  옵션형 혜택: 카드 설정에서 고른 값(choices[group])이 choice 일 때만 적용
// 카드 단위 필드: goals(실적 구간), exCats(혜택 계산에서 빼는 분류), totalCap(모든 혜택 합계 월 한도),
//   groups(옵션 고르기 목록), choices(기본 선택)

const SS_TIER = [[300000, 2000], [600000, 4000], [900000, 6000]];
const COFFEE = '스타벅스, 투썸, 카페베네, 탐앤탐스, 커피빈, 엔제리너스, 할리스, 파스쿠찌, 아티제, 폴바셋, 폴 바셋';
const CVS = 'CU, GS25, 세븐일레븐, 이마트24, 미니스톱, 편의점';
const DELIVERY = '쿠팡이츠, 배민, 배달의민족, 요기요';
const ONLINE = '쿠팡, G마켓, 지마켓, 11번가, 옥션, 위메프, 티몬, SSG, 쓱닷컴, 롯데온, GSSHOP, 마켓컬리, 컬리';
const MOVIE = 'CGV, 메가박스, 롯데시네마';
const MOBILE_BILL = '핸드폰 요금, 휴대폰 요금, 이동통신';

export const CARD_PRESETS = [
  {
    id: 'samsung2v3',
    rev: 2, // 2: 피자 건당 2만원 이상
    name: '삼성카드 2 V3',
    match: ['삼성카드 2', '삼성카드2', '삼성'],
    note: '전월 30만원 이상. 한도는 전월실적 30만/60만/90만원 구간별 2천/4천/6천원. 결제일 할인.',
    goals: [300000, 600000, 900000],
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
      { name: '대중교통·택시 10%', type: 'rate', value: 10, capTiers: SS_TIER, minPerf: 300000, keywords: '택시, 버스, 지하철, 후불교통' },
      { name: '이동통신 10%', type: 'rate', value: 10, capTiers: SS_TIER, minPerf: 300000, keywords: MOBILE_BILL },
      { name: '커피전문점 10%', type: 'rate', value: 10, cap: 5000, minPerf: 300000, keywords: COFFEE },
      { name: '편의점·배달앱 5%', type: 'rate', value: 5, capTiers: SS_TIER, minPerf: 300000, keywords: `${CVS}, ${DELIVERY}`, group: 'opt', choice: '1' },
      { name: '온라인쇼핑몰·슈퍼마켓 5%', type: 'rate', value: 5, capTiers: SS_TIER, minPerf: 300000, keywords: `${ONLINE}, 슈퍼, 이마트에브리데이, GS더프레시, 롯데슈퍼`, exKeywords: '쿠팡이츠, 쓱7클럽', group: 'opt', choice: '1' },
      { name: '온라인쇼핑몰·트렌디패션 5%', type: 'rate', value: 5, capTiers: SS_TIER, minPerf: 300000, keywords: `${ONLINE}, 유니클로, 자라, ZARA, H&M, 무신사, 탑텐, 스파오`, exKeywords: '쿠팡이츠', group: 'opt', choice: '2' },
      { name: '헬스&뷰티·제과점 5%', type: 'rate', value: 5, capTiers: SS_TIER, minPerf: 300000, keywords: '올리브영, 롭스, 랄라블라, 파리바게뜨, 뚜레쥬르', group: 'opt', choice: '2' },
      { name: '주유 2,000원', type: 'fixed', value: 2000, countTiers: [[300000, 1], [600000, 2], [900000, 3]], minPerf: 300000, keywords: '주유, SK에너지, GS칼텍스, S-OIL, 현대오일뱅크', group: 'pick', choice: 'oil' },
      { name: '피자전문점 2,000원', type: 'fixed', value: 2000, minAmt: 20000, countTiers: [[300000, 1], [600000, 2], [900000, 3]], minPerf: 300000, keywords: '피자', group: 'pick', choice: 'pizza' },
      { name: '생활잡화 2,000원', type: 'fixed', value: 2000, countTiers: [[300000, 1], [600000, 2], [900000, 3]], minPerf: 300000, keywords: '다이소, 생활잡화', group: 'pick', choice: 'living' },
      { name: '카셰어링 2,000원', type: 'fixed', value: 2000, countTiers: [[300000, 1], [600000, 2], [900000, 3]], minPerf: 300000, keywords: '쏘카, 그린카, 카셰어링', group: 'pick', choice: 'carshare' },
      { name: '영화 5,000원', type: 'fixed', value: 5000, maxCount: 1, minPerf: 300000, keywords: MOVIE, exKeywords: '포토플레이, 매점, 팝콘' },
      { name: '해외 1.5%', type: 'rate', value: 1.5, keywords: '해외결제, 해외' },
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
    name: '신한카드 주거래 신용',
    match: ['신한'],
    note: '전월 30만원 이상, 신한은행 결제계좌 기준. 마이신한포인트 월 최대 5만. 상품권은 적립 제외.',
    goals: [300000],
    exCats: ['상품권'],
    totalCap: 50000,
    benefits: [
      { name: '쇼핑 2%', kind: 'point', type: 'rate', value: 2, minPerf: 300000, keywords: '이마트, 롯데마트, 홈플러스, 백화점, 11번가, G마켓, 지마켓, 옥션, 쿠팡', exKeywords: '쿠팡이츠, 이마트24' },
      { name: '생활 4% (이동통신·버스·지하철·도시가스)', kind: 'point', type: 'rate', value: 4, minPerf: 300000, keywords: `${MOBILE_BILL}, 후불교통, 버스, 지하철, 도시가스` },
      { name: '기본 0.7%', kind: 'point', type: 'rate', value: 0.7, minPerf: 300000, base: true },
    ],
  },
  {
    id: 'kbKpassCheck',
    name: 'KB국민 K-패스 체크카드',
    match: ['K패스', 'K-패스', 'k패스'],
    note: '전월 20만원 이상. 포인트리 적립. 정부 K-패스 환급은 따로 들어와서 넣지 않았어요.',
    goals: [200000],
    benefits: [
      { name: '대중교통 10%', kind: 'point', type: 'rate', value: 10, cap: 2000, minPerf: 200000, keywords: '버스, 지하철, 후불교통' },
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
    for (const pb of p.benefits) {
      const b = (cs.benefits || []).find(x => x.name === pb.name);
      if (b && pb.minAmt && !b.minAmt) b.minAmt = pb.minAmt;
    }
    cs.presetRev = p.rev;
    changed = true;
  }
  return changed;
}

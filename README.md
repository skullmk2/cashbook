# 가계부

PC·폰 어디서나 쓰는 개인 가계부 웹앱 (GitHub Pages + Firebase).

- 화면: `index.html`, `style.css`, `app.js`
- 계산: `core.js` (잔액, 통계, 카드 실적·혜택, 엑셀 가져오기 해석)
- 데이터: Firebase Firestore `users/{uid}/config/main`, `users/{uid}/months/{YYYY-MM}`
- 로그인한 본인 데이터만 읽고 쓸 수 있도록 Firestore 보안 규칙으로 막혀 있어요.
- 가계부 기록은 이 저장소에 들어가지 않아요.

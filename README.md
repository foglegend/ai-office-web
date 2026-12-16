# AI 비서실 대시보드
대표님 + 뮤즈 · 피클 · 그록이 모이는 웹 채팅방 (정적 HTML/JS, GitHub Pages).
- Google 로그인 게이트 — 세션 토큰은 `sessionStorage`에만 저장, 401이면 로그인 화면으로.
- 참가자 토글(포함/제외), 1:1 버튼, 전체 회의 버튼.
- 회의 턴 4/6/8/12/20/30 선택(기본 8), 회의 중 +4턴 연장 버튼.
- 피드 5초 폴링, 회의 n/N 배지, 390px 모바일 대응.
- 말풍선: 대표님 오른쪽 노랑(#FEE500), 뮤즈 연보라, 피클 민트, 그록 하늘색, 제미나이 노랑(#FFE87C·테두리 #E0B100).

## 배포 전 설정
`config.js`의 두 값을 교체하세요. 비밀값은 절대 넣지 않습니다.
- `RELAY_URL` — Render 릴레이 주소
- `GOOGLE_CLIENT_ID` — Google OAuth 클라이언트 ID (공개 값)

GitHub Pages: 저장소 Settings → Pages → Branch `main` / root.
대시보드 주소(`https://foglegend.github.io/ai-office-web/`)를
Google OAuth 승인된 JavaScript 원본과 릴레이 `ALLOWED_ORIGINS`에 등록해야 합니다.



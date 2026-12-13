# 특허 기한 앱 — Claude 연동(MCP 서버) 안내

Claude가 특허 기한 장부를 **조회·등록·수정·완료 처리**할 수 있게 해 주는 서버입니다.
Firebase Cloud Functions에서 돌아가고, **본인 Google 계정으로 로그인해야만** 연결됩니다.
Claude가 바꾼 내용은 앱(Firebase 동기화 모드)에 바로 반영됩니다.

- 커넥터 주소: **`https://patent-deadline.web.app/mcp`**

## Claude가 쓸 수 있는 기능

| 도구 | 하는 일 |
|---|---|
| `list_deadlines` | 기한 목록 조회 (진행 중/완료/전체, 고객·관리번호 검색, N일 이내) |
| `get_deadline` | 한 건 자세히 보기 |
| `list_events` | 일정 조회·검색 (제목·메모 검색, 앞으로/지난/전체, 기간 지정) |
| `get_event` | 일정 한 건 자세히 보기 |
| `add_deadline` | 새 기한 등록 (같은 관리번호·같은 업무 단계의 진행 중 줄이 있으면 거절) |
| `update_deadline` | 기한·고객·업무·메모 등 수정 |
| `complete_deadline` | 보고 완료 / 제출 완료 / 보고문서·제출문서 작성 완료, 또는 그 취소 |

삭제와 일정(events) 추가·수정·삭제는 넣지 않았습니다(일정은 조회만 됩니다). 삭제와 일정 편집은 앱에서 직접 하세요.

## 보안 구조

- 연결하려면 Google 로그인이 필요하고, **배포할 때 정한 이메일(ALLOWED_EMAIL) 한 개만** 통과합니다.
- 인가 코드는 Claude의 콜백 주소(`claude.ai`, `claude.com`)로만 보냅니다. 다른 주소로 등록하려는 클라이언트는 거절합니다.
- 액세스 토큰은 1시간, 갱신 토큰은 30일이고 쓸 때마다 새로 바뀝니다. 서버에는 토큰의 해시값만 저장합니다(`mcp_*` 컬렉션은 앱의 보안 규칙상 브라우저에서 접근할 수 없습니다).
- 연결을 끊으려면 Claude에서 커넥터를 지우면 됩니다. 전부 즉시 막으려면 Firestore 콘솔에서 `mcp_tokens` 컬렉션을 지우세요.

---

## 배포 (한 번만, PC에서 15분 정도)

### 0. 준비
1. **요금제:** Cloud Functions는 Firebase **Blaze(종량제) 요금제**에서만 배포됩니다. 콘솔 왼쪽 아래 **업그레이드**에서 바꿉니다.
   한 사람이 쓰는 정도면 무료 사용량 안에 들어가지만, 결제 수단을 등록해야 하니 **예산 알림**(예: 월 1,000원)을 같이 걸어 두세요.
2. PC에 [Node.js 22](https://nodejs.org)를 설치합니다.
3. 명령 창에서:
   ```
   npm install -g firebase-tools
   firebase login
   ```

### 1. 코드 받기
```
git clone https://github.com/qasasdf9322-create/patent-deadline.git
cd patent-deadline
git checkout claude/admiring-lamport-8u2lt3
cd functions && npm ci && cd ..
```

### 2. 배포
```
firebase deploy --only functions,hosting
```
- 처음에 **ALLOWED_EMAIL**을 물어봅니다 → 앱에 Firebase로 로그인할 때 쓰는 **본인 Google 이메일**을 넣습니다.
  (값은 `functions/.env.patent-deadline` 파일에 저장되고, git에는 올라가지 않게 해 두었습니다.)
- PUBLIC_URL, EXTRA_REDIRECT_URIS를 물으면 그냥 Enter (기본값 사용).
- 필요한 Google Cloud API는 처음 배포할 때 자동으로 켜집니다. 처음에는 몇 분 걸릴 수 있습니다.
- ⚠️ 이 프로젝트의 Firebase Hosting(`patent-deadline.web.app`)에 이미 다른 것을 올려 두었다면 덮어씌워집니다. 앱 자체는 GitHub Pages에 있으니 보통은 문제없습니다.

배포가 끝나면 브라우저로 `https://patent-deadline.web.app/` 을 열어 「특허 기한 관리 MCP 서버」 화면이 나오는지 확인합니다.

### 3. Claude에 연결
1. claude.ai → **설정 → 커넥터 → 커스텀 커넥터 추가 (Add custom connector)**
2. 이름: `특허 기한`, URL: **`https://patent-deadline.web.app/mcp`**
   (고급 설정의 OAuth Client ID/Secret은 **비워 둡니다** — 자동 등록됩니다.)
3. **연결** → 뜨는 창에서 **Google로 로그인하고 허용** → 본인 계정 선택
4. 대화에서 "이번 주 기한 알려줘", "CIP261900 OA대응 보고 완료 처리해줘"처럼 쓰면 됩니다.

---

## GitHub 보안 알림(비밀키 노출) 정리

알림의 대상은 `index.html`(그리고 이 서버의 `functions/index.js`)에 들어 있는 Firebase 웹 설정의 `apiKey`(`AIza…`)입니다.
저장소 이력 전체를 검사했고, 이것 말고 다른 비밀값(Claude API 키, 서비스 계정 키 등)은 없었습니다.

- 이 키는 **비밀번호가 아니라 프로젝트 식별자**입니다. 웹 앱은 구조상 이 값을 브라우저에 내려보내야 하므로 숨길 수 없고, 키를 바꿔도 새 키가 다시 공개됩니다. 데이터는 `firestore.rules`(본인 uid만 읽기·쓰기)가 지킵니다.
- 그래도 남의 사이트에서 이 키로 할당량을 쓰는 일을 막으려면 **키 사용처를 제한**하세요:
  1. [Google Cloud 콘솔 → API 및 서비스 → 사용자 인증 정보](https://console.cloud.google.com/apis/credentials?project=patent-deadline)
  2. `Browser key (auto created by Firebase)` 클릭 → **애플리케이션 제한사항: 웹사이트**
  3. 허용 웹사이트에 추가:
     `https://qasasdf9322-create.github.io/*`, `https://patent-deadline.web.app/*`, `https://patent-deadline.firebaseapp.com/*`
  4. 저장 후 앱과 커넥터 로그인이 잘 되는지 확인
- 그다음 GitHub 알림은 **Close as → Won't fix**(또는 False positive)로 닫고, 사유에 "Firebase web API key (public by design), restricted by HTTP referrer"라고 적으면 됩니다.

---

## 고칠 때 (개발자용)

- 코드: `functions/src/` — `deadlines.js`(장부 규칙, 앱의 `finish()`와 동일), `events.js`(일정 조회), `mcp.js`(도구), `oauth.js`(인증), `app.js`(라우팅)
- 로컬 시험: `functions/.env.local`에 `ALLOWED_EMAIL=…`, `PUBLIC_URL=http://127.0.0.1:5000`을 넣고 `firebase emulators:start`

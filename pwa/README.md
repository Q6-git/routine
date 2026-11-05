# 하루 여섯 칸 — 설치형 앱(PWA)

Claude 아티팩트 버전(`habit-tracker/index.html`)과 같은 화면·기능을, 휴대폰 홈 화면에 설치해 쓰는 앱으로 만든 것입니다.

| | 아티팩트 버전 | PWA 버전 |
|---|---|---|
| 여는 방법 | claude.ai 링크 (로그인 필요) | 홈 화면 아이콘, 전체 화면 |
| 오프라인 | 열려 있을 때만 버팀 | 오프라인에서도 열리고 기록됨 |
| 기록 위치 | claude.ai 저장소 | **이 휴대폰** (localStorage) |
| Claude 코칭 | 자동 (주간 리뷰가 직접 읽음) | 백업 파일을 Claude에게 올려야 함 |

## 구조

- `build.py` — 아티팩트 페이지를 감싸 `index.html`을 만들고 `seed.json`(설정 + 과거 운동 36회)을 씁니다. **앱을 고칠 때는 `habit-tracker/index.html`만 고치고 `python3 pwa/build.py`를 다시 돌립니다.**
- `local-db.js` — 아티팩트의 저장소와 같은 모양(doc/collection, set/delete, onSnapshot)을 폰 안에 구현. 나중에 Firestore 버전으로 이 파일만 바꾸면 여러 기기 동기화가 됩니다.
- `sw.js` — 오프라인 캐시. 화면 파일은 네트워크 우선(업데이트 반영), 아이콘·글꼴은 캐시 우선.
- `manifest.webmanifest`, `icon-*.png` — 설치 정보. 홈 아이콘을 길게 누르면 "운동 기록" 바로가기.
- 저장소 루트의 `firebase.json` — Firebase Hosting 설정 (`pwa/` 폴더를 배포).

## 배포 (Firebase Hosting, 한 번만)

Firebase 계정이 필요해서 직접 하셔야 합니다. Firebase Studio에서 이 저장소를 열거나, 컴퓨터 터미널에서:

```bash
npm install -g firebase-tools
```

```bash
firebase login
```

```bash
firebase init hosting
```
(기존 프로젝트 선택 또는 새로 만들기 → public 폴더 `pwa` → single-page app: No → 기존 파일 덮어쓰기: **No**)

```bash
firebase deploy --only hosting
```

나온 주소(`https://<프로젝트>.web.app`)를 휴대폰 Chrome으로 열고 메뉴 ⋮ → **앱 설치**(또는 홈 화면에 추가).

## 아티팩트 버전과의 관계

두 버전의 기록은 **서로 연결되지 않습니다.** 하나를 골라 쓰세요.
PWA로 옮길 때는 처음 실행 시 `seed.json`(11/3까지의 운동 기록)이 들어가고, 그 뒤 기록은 폰에 쌓입니다.

## 다음 단계 (필요해지면)

- `local-db.js` → Firestore 어댑터로 교체: 폰 교체·여러 기기 동기화, 백업 불필요
- 주간 리뷰가 Firestore를 읽도록 연결하면 코칭도 자동화

# AI PT 앱 — 초기 스펙

> 작성: 2026-11-05 / 상태: 초안, 미결정 항목 있음
> 함께 읽을 파일: `workout-log.md` (기존 기록), `coaching-rules.md` (판단 규칙)

---

## 1. 배경과 목적

### 해결하려는 불편 (우선순위 순)

1. **삼성노트 자유 텍스트 기록이 불편하다** ← 1순위
   - 표기가 매번 다름 (`50 15 4`, `50x15`, `50 12 12 12`)
   - 종목명 오타·혼용 (`overheard press`, `abductor`/`hip adduction`)
   - 집계·비교 불가
2. **기록을 AI 대화에 옮기는 것이 번거롭다**
   - 매번 노트에서 복사 → 붙여넣기 → 맥락 재설명

### 목적
- 운동 습관 체크
- 근력 향상 코칭

### 사용자
혼자 사용. 배포·멀티유저 고려하지 않음.

---

## 2. 범위

### 포함 (v1)
- 폼 기반 운동 기록 입력
- 직전 세션 기준 다음 세션 중량 제안 (`coaching-rules.md` §2)
- 주간 집계 화면 (세션 수, 부위별 세트 수, 공백 경고)
- AI 대화용 컨텍스트 파일 내보내기

### 제외 (v1)
- 실시간 LLM 코칭 레이어 — 내보내기로 대체
- 식단 기록 — 삼성헬스 등 기존 앱 사용 중
- 멀티유저·인증

### 설계 메모: 습관 추적과 코칭의 분리

기록 엔진만으로는 습관 추적이 되지 않는다. 질문이 다르다.

| | 기록 엔진 | 습관 추적 |
|---|---|---|
| 답하는 질문 | 다음에 몇 kg? | 이번 주 몇 번 갔나? |
| **입력이 없을 때** | 아무 일도 안 일어남 | **공백 경고** |
| 1종목 중단 세션 | 그냥 저장 | **이상 신호 감지** |

실제 문제는 입력된 세션의 질이 아니라 **입력 자체가 끊긴 3주**였다(10/22~11/3).
따라서 집계·경고 화면은 선택이 아니라 필수. 다만 같은 DB에 집계 쿼리를 얹는 수준이라 구현 비용은 작다.

---

## 3. 데이터 모델 (초안)

```
Exercise (종목 마스터)
  id
  name_ko          "체스트 프레스"
  name_en          "chest press"
  category         push / pull / legs / core / cardio
  location         gym / home / both
  unit             kg / bodyweight / time / distance
  default_rep_range  "8-12" | "12-15"
  is_restricted    bool      ← 어깨 제약으로 현재 금지
  restriction_note text

Session (세션)
  id
  date
  location         gym / home / outdoor
  type             upper / lower / full / bodyweight / cardio
  note

SetLog (세트)
  id
  session_id
  exercise_id
  set_order
  weight          nullable (맨몸 운동)
  reps
  rir             '-' | '1' | '0' | null
  note

CardioLog
  session_id
  kind            running / cycling / swimming / incline_walk
  duration_min
  distance_km     nullable
  avg_pace        nullable   ← BikeErg는 /1000m
  rpm             nullable

Metric (모니터링 지표)
  date
  key             shoulder_wall_walk_height / bodyweight / ...
  value
  note
```

### 종목 마스터 초기값

실제 사용 종목은 많지 않다. 드롭다운을 위해 고정 목록으로 시작한다.

**헬스장 (push)**
chest press, overhead press ⚠, pectoral fly ⚠, standing lateral raise ⚠, arm extension, 중립그립 덤벨 숄더프레스

**헬스장 (pull)**
row, pull down, lat machine, rear deltoid, arm curl, 페이스풀, 밴드 외회전

**헬스장 (legs)**
seated leg press, leg extension, leg curl, leg curl (drax), RDL, hip adduction, hip abduction, 카프레이즈

**홈트 (맨몸)**
푸쉬업, 친업, 크런치, 레그레이즈, 맨몸스쿼트, 카프레이즈, 플랭크

**유산소**
러닝, 사이클(BikeErg), 경사 걷기, 수영

⚠ = `is_restricted: true` (어깨 제약, `coaching-rules.md` §6)

---

## 4. 입력 폼 설계

**가장 중요한 요구사항.** 운동 직후 땀 흘리며 폰으로 입력한다. 번거로우면 삼성노트보다 못하다.

### 목표
**한 세트당 탭 2번 이내**

### 규칙
- 종목명 직접 입력 금지 → **드롭다운**. 최근 사용 순 정렬
- 무게·횟수는 **직전 세션 값이 미리 채워진 상태**로 표시. 수정만 하면 됨
- RIR은 3개 버튼: `-` / `1` / `0`
- **"이전 세트 복사" 버튼** 하나 — 대부분의 세트는 앞 세트와 동일
- 세션 템플릿: "상체 A", "하체", "홈트" 선택 시 종목 목록이 미리 깔림
- 제한 종목(`is_restricted`)은 선택 시 경고 표시

### 화면 흐름
```
[세션 시작] → 템플릿 선택 → 종목별 세트 입력 → [세션 종료]
                                  ↓
                          제안 중량 표시 (직전 기록 + 증량 규칙)
```

---

## 5. 제안 로직

`coaching-rules.md` §2를 그대로 구현.

```
function suggestNextWeight(exercise, lastSession):
    sets = lastSession.sets(exercise)
    rirs = sets.map(s => s.rir ?? '-')     # 미기록은 '-'(여유)로 간주

    if rirs.count('0') >= 2:
        return lastWeight * 0.9            # 감량
    if rirs.last in ['0', '1'] and rirs[:-1].all('-'):
        return lastWeight                  # 유지 (이상적)
    if rirs.all('-'):
        increment = (category == 'legs') ? 5 : 2.5
        return lastWeight + increment      # 증량
    return lastWeight
```

주당 총 증량 10% 상한을 별도 체크한다.

---

## 6. 집계 / 경고 화면

| 지표 | 표시 |
|---|---|
| 이번 주 세션 수 | 하한선 2회 대비 |
| 부위별 주간 세트 수 | 목표 10~20세트 대비 |
| 마지막 수행일 | 부위별 (예: 하체 20일 전 ⚠) |
| 중단 세션 감지 | 종목 2개 이하로 끝난 세션 |
| 어깨 도달 높이 | 주 1회 입력, 추세 그래프 |

### 경고 조건
- 특정 부위 7일 이상 미수행
- 주 2회 미달
- 제한 종목 수행 기록
- 어깨 도달 높이 하락 → 병원 재방문 기준 안내

---

## 7. AI 대화용 내보내기

2순위 불편을 해결하는 기능.

- 최근 N주 로그를 **마크다운으로 생성** → 복사 또는 파일 저장
- `coaching-rules.md` 내용을 함께 첨부할지 선택
- 형식은 `workout-log.md`와 동일하게

---

## 8. 미결정 사항 ★ Claude Code에서 먼저 정할 것

### (1) 플랫폼
- **PWA 권장** — 헬스장에서 폰으로 쓰므로 홈 화면 추가 가능해야 함
- 네이티브 앱은 1인 사용에 과함

### (2) 데이터 보관 위치 — **스키마 설계가 달라지므로 가장 먼저 결정**

| 선택지 | 장점 | 단점 |
|---|---|---|
| 브라우저 로컬 (IndexedDB) | 서버 불필요, 가장 간단 | 폰 교체 시 소실 |
| 서버 + SQLite | 어디서든 접근, 백업 | 호스팅 필요 |
| **파일 기반 (Obsidian 볼트에 md/JSON)** | 이미 Obsidian 사용 중. **Claude Code가 직접 읽을 수 있음** → 내보내기 불필요 | 쿼리·집계 구현이 번거로움 |

세 번째가 2순위 불편(기록을 AI에 옮기기)을 구조적으로 해소한다. 검토 가치 있음.

### (3) 홈트 장비 목록 — **미확인**
- 기록상 맨몸 종목만 존재: 푸쉬업, 친업, 크런치, 맨몸스쿼트, 카프레이즈, 레그레이즈
- 친업 기록이 있으므로 **철봉은 있는 것으로 추정**
- **덤벨·밴드 유무 확인 필요.** 밴드가 없으면 어깨 재활에 필요한 외회전·페이스풀을 집에서 할 수 없음
- 이 목록이 확정돼야 홈트 종목 드롭다운과 홈트 프로그램을 짤 수 있음

---

## 9. 구현 순서 제안

1. 데이터 모델 + 종목 마스터 시딩
2. `workout-log.md` 마이그레이션 (8/19~11/3 기존 기록 임포트)
3. 입력 폼 — 여기에 가장 많은 공을 들일 것
4. 제안 로직
5. 집계·경고 화면
6. 내보내기

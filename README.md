# 오늘의 진짜 정보판 — USD/KRW 환율

SKT ALEPH 과제 4 · 외부 데이터 모니터링 대시보드 개발

- 결과물: https://jaeminlee93.github.io/external-data-dashboard/
- 추적 값: 미국 달러 1달러의 원화 환율(USD/KRW)
- 원천: [Frankfurter v1](https://api.frankfurter.dev/v1/latest?base=USD&symbols=KRW) — 유럽중앙은행(ECB) 기준환율, API 키 없음, 개인정보 없음
- 로그인·계정·비밀번호 없이 새 시크릿 창에서 바로 열립니다.

## 화면 구성

| 탭 | 내용 |
|---|---|
| 실제 데이터 (`#live`) | 현재 값·단위·출처·출처 시각·조회 시각·기준 시간대, 전일 대비, 일별 기록표, 원본·저장값·화면값 대조 |
| 장애 시험(합성) (`#test`) | 공개 fixture 9개 재생. 실패 5종, 마지막 정상값 보존, 다시 시도와 회복 |

## 동작 구조

| 구성 요소 | 하는 일 |
|---|---|
| `core.js` | 정규화·검증·일별 저장·실패 처리. 수집기와 화면의 시험 재생이 같은 파일을 씁니다. |
| `scripts/collect.mjs` | 환율을 받아 정규화하고 `data/daily.json`에 저장합니다. 원본 응답은 `data/raw/<날짜>.json`에 남깁니다. |
| `.github/workflows/collect.yml` | 매일 09:07 KST에 수집기를 돌리고 바뀐 `data/`를 커밋합니다. 수동 실행도 됩니다. |
| `index.html` · `app.js` · `style.css` | GitHub Pages 공개 화면입니다. |
| `fixtures/` | 공개 합성 fixture 9개와 manifest입니다(계약 1.1.0). |

## 저장 규칙

- 일별 고유키는 `signal_id + record_date`입니다. `record_date`는 조회 시각을 `Asia/Seoul` 날짜로 바꾼 값입니다.
- 같은 날짜에 다시 성공하면 그 날짜 행 하나만 갱신합니다. `record_id`는 바뀌지 않습니다.
- 다음 날짜에 성공하면 새 행을 만듭니다.
- 수집기는 임시 파일에 쓴 뒤 이름을 바꿔 원자적으로 저장합니다.
- 실패하면 행과 원본 파일을 건드리지 않습니다. 상태만 `stale / 오류코드`로 바꿉니다.

## 값과 시각의 뜻

| 항목 | 뜻 |
|---|---|
| 값 | `rates.KRW ÷ amount`, 소수 넷째 자리 |
| 단위 | `KRW` (1 USD 기준) |
| 출처 시각 | 응답의 기준일(`date`)에 ECB 고시 시각 16:00(프랑크푸르트)을 붙인 시각 |
| 조회 시각 | 수집기가 요청을 보낸 시각(`fetched_at`) |
| 기준 시간대 | `Asia/Seoul` (KST, UTC+9) |
| 전일 대비 | 현재 날짜 저장값 − 바로 앞 날짜 저장값 (같은 단위일 때만) |

ECB는 주말·휴일에 고시하지 않습니다. 그날 조회하면 직전 영업일 값이 그대로 저장되고 전일 대비는 0이 될 수 있습니다.

## 실패 처리

| 오류 코드 | 원인 | 화면 표시 |
|---|---|---|
| `timeout` | 제한시간(10초) 안에 응답 없음 | 응답 지연 |
| `auth` | 외부 원천의 401/403 거절 | 외부 원천 인증 거절 |
| `rate_limit` | 429 호출 제한 | 호출 제한 |
| `offline` | 네트워크 연결 실패 | 오프라인 |
| `schema_error` | 응답 형식이 다름 | 응답 형식 변경 |

`auth`는 외부 데이터 원천의 오류 코드입니다. 이 앱에는 로그인이 없습니다.

## 공개 fixture 대조

| 항목 | 값 |
|---|---|
| package_id | `aleph-t04-real-information-board-public-contract-v2` |
| fixture 계약 | 1.1.0 |
| 해시 대조 | 받은 꾸러미 17개 파일의 SHA-256이 `asset-manifest.json`과 모두 일치 |

합성 fixture의 D1/D2는 합성 시계입니다. 실제 날짜 2건의 기록을 대신하지 않습니다.

## 직접 실행

```bash
npm test                 # fixture 재생·수집기 테스트 (의존성 없음, Node 20 이상)
npm run collect          # 실제 환율을 한 번 수집해 data/를 갱신
python -m http.server    # http://localhost:8000 에서 화면 확인
```

## 비밀값과 개인정보

- 원천이 키를 요구하지 않으므로 저장소·배포 파일·네트워크 응답 어디에도 비밀키가 없습니다.
- 화면과 저장 파일에는 환율·시각·출처만 있고 개인정보나 개인 기록은 없습니다.

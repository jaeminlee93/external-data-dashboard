# 인수인계 문서 — 일별 기록 CSV 내보내기 (과제 5)

- 저장소: https://github.com/jaeminlee93/external-data-dashboard (브랜치 `main`)
- 기반 commit(작업 시작): `fa1ddeddf0de15de354a3d62d2b68579c40f0bcc`
- 버전 ID: 이 문서가 처음 들어간 commit = AI A 종료 commit (플랫폼 인계 기록에 전체 해시 기재)

## 1. 목표
과제 4 KEV 관제판에 "일별 기록 CSV 내보내기"를 완성한다.
- `core.js`의 `toDailyCsv(state)`: UTF-8 BOM + 머리글 + CRLF, `record_date` 오름차순, RFC 4180 감싸기
- 실시간 관제 탭(`#live`)에 "CSV 내려받기" 버튼 → `kev-daily-<오늘 KST 날짜>.csv` 저장
- 완료 조건: `npm run test:handover` 10/10 통과, `npm test` 18/18 유지

## 2. 현재 상태
- `toDailyCsv`·`CSV_COLUMNS`를 `core.js` 아래쪽(`return {` 바로 위)에 추가했고 export에도 넣었다.
- 구현됨: 입력 검사(TypeError), 날짜 정렬, 머리글, BOM, CRLF, 숫자 그대로 출력, 입력 불변.
- 미구현: `csvField(v)`가 값을 `String(v)`로만 바꾼다. 쉼표·큰따옴표·줄바꿈 감싸기가 없다 (`TODO(인계)` 주석 2곳).
- 미구현: 화면 버튼. `index.html`·`app.js`는 손대지 않았다.

## 3. 실행 명령
필요: Node.js 20 이상, Git. 설치할 의존성 없음(`npm install` 불필요). 환경 변수 없음.
```bash
git clone https://github.com/jaeminlee93/external-data-dashboard.git
cd external-data-dashboard
npm run test:handover     # 고정 검사 10개
npm test                  # 기존 테스트 18개
python -m http.server 8000   # 화면 확인: http://localhost:8000/#live
```

## 4. 통과 검사 (A 종료 시점: 7/10)
| 결과 | 검사 |
|---|---|
| 통과 | H01 빈 상태, H02 1건, H03 정렬, H07 숫자, H08 실패 뒤 동일, H09 입력 불변, H10 TypeError |
| 실패 | H04 쉼표 감싸기, H05 큰따옴표 두 번 쓰기, H06 줄바꿈 감싸기 |

처음 실패하는 검사: H04 — `,"CISA, KEV",` 를 기대했으나 감싸지 않은 `,CISA, KEV,` 가 나옴.

## 5. 남은 문제
- `csvField`에 RFC 4180 규칙이 없다: 값에 `,` `"` `\r` `\n` 중 하나라도 있으면 전체를 `"`로 감싸고, 안의 `"`는 `""`로 바꾼다.
- 버튼이 없다.

## 6. 다음 작업 (순서대로)
1. `core.js`의 `csvField`에 위 규칙을 넣는다 → `npm run test:handover` 10/10 확인.
2. `index.html`의 실시간 탭 "일별 기록" 패널 근처에 `<button id="csv-download">CSV 내려받기</button>`를 둔다.
3. `app.js`에서 버튼 클릭 시 `T04Core.toDailyCsv(현재 live 상태)` → `Blob`(`text/csv;charset=utf-8`) → `<a download>`로 저장한다. 파일명 날짜는 `T04Core.kstDate(new Date().toISOString())`.
4. 기록이 0건이면 버튼을 비활성화하거나 머리글만 있는 파일을 낸다.
5. `index.html`의 `?v=kev-4` 를 `?v=kev-5`로 올린다(브라우저 캐시 갱신).
6. `npm run test:handover`, `npm test`를 다시 돌려 10/10, 18/18을 확인하고 commit한다.

## 7. 변경 금지 범위
- `tests/handover.test.mjs`: 삭제·조건 완화·기대값 변경 금지.
- `tests/replay.test.mjs`, `fixtures/`, `data/`, `.github/`, `scripts/collect.mjs`: 수정 금지.
- `core.js`의 기존 함수(정규화·저장·실패 처리)의 동작 변경 금지. CSV 관련 코드만 고친다.
- 화면 탭 구조·디자인 변경 금지. 버튼 하나만 추가한다.
- `app.js`는 CSP(콘텐츠 보안 정책) 때문에 `innerHTML`·인라인 스크립트를 쓰지 않는다. 기존 `el()` 함수로 요소를 만든다.

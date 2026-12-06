// 과제 5 고정 검사 10개 — 일별 기록 CSV 내보내기 (T04Core.toDailyCsv)
// 이 파일은 AI A 시작 전에 고정했습니다. 삭제·조건 완화·기대값 변경을 하지 않습니다.
// 실행: npm run test:handover
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const core = createRequire(import.meta.url)('../core.js');

const BOM = '﻿';
const HEADER = 'record_date,normalized_value,unit,source_name,source_url,source_time,fetched_at,record_timezone,record_id';
const URL = 'https://raw.githubusercontent.com/cisagov/kev-data/main/known_exploited_vulnerabilities.json';

function reading(date, value, extra = {}) {
  return {
    signal_id: 'cisa-kev-count',
    normalized_value: value,
    unit: '건',
    source_name: 'CISA KEV',
    source_url: URL,
    source_time: `${date}T00:00:00.000Z`,
    fetched_at: `${date}T00:07:00.000Z`,
    record_timezone: 'Asia/Seoul',
    record_date: date,
    ...extra
  };
}

function stateWith(...readings) {
  let st = core.resetEvaluationState();
  for (const r of readings) st = core.applySuccessfulReading(st, r);
  return st;
}

function line(date, value, name = 'CISA KEV') {
  return `${date},${value},건,${name},${URL},${date}T00:00:00.000Z,${date}T00:07:00.000Z,Asia/Seoul,cisa-kev-count-${date}`;
}

test('H01 빈 상태는 BOM + 머리글 한 줄만 낸다', () => {
  assert.equal(core.toDailyCsv(core.resetEvaluationState()), `${BOM}${HEADER}\r\n`);
});

test('H02 기록 1건은 머리글 + 데이터 1줄을 정확히 낸다', () => {
  const st = stateWith(reading('2026-12-04', 1811));
  assert.equal(core.toDailyCsv(st), `${BOM}${HEADER}\r\n${line('2026-12-04', 1811)}\r\n`);
});

test('H03 여러 날짜는 record_date 오름차순으로 낸다', () => {
  const st = stateWith(reading('2026-12-05', 1814), reading('2026-12-04', 1811));
  const rows = core.toDailyCsv(st).replace(BOM, '').split('\r\n');
  assert.deepEqual(rows.slice(1, 3).map((r) => r.slice(0, 10)), ['2026-12-04', '2026-12-05']);
});

test('H04 쉼표가 든 값은 큰따옴표로 감싼다', () => {
  const st = stateWith(reading('2026-12-04', 1811, { source_name: 'CISA, KEV' }));
  assert.ok(core.toDailyCsv(st).includes(',"CISA, KEV",'));
});

test('H05 큰따옴표가 든 값은 따옴표를 두 번 써서 감싼다', () => {
  const st = stateWith(reading('2026-12-04', 1811, { source_name: 'CISA "KEV"' }));
  assert.ok(core.toDailyCsv(st).includes(',"CISA ""KEV""",'));
});

test('H06 줄바꿈이 든 값은 큰따옴표로 감싸고 줄 수를 늘리지 않는다', () => {
  const st = stateWith(reading('2026-12-04', 1811, { source_name: 'CISA\nKEV' }));
  const csv = core.toDailyCsv(st);
  assert.ok(csv.includes(',"CISA\nKEV",'));
  assert.equal(csv.split('\r\n').length, 3);
});

test('H07 숫자는 쉼표 없이 원래 값 그대로 낸다', () => {
  const st = stateWith(reading('2026-12-04', 1811), reading('2026-12-05', 1468.12));
  const rows = core.toDailyCsv(st).split('\r\n');
  assert.equal(rows[1].split(',')[1], '1811');
  assert.equal(rows[2].split(',')[1], '1468.12');
});

test('H08 실패(stale) 뒤에도 CSV는 실패 전과 같다', () => {
  const st = stateWith(reading('2026-12-04', 1811));
  const before = core.toDailyCsv(st);
  const after = core.toDailyCsv(core.applyError(st, 'timeout'));
  assert.equal(after, before);
});

test('H09 입력 상태를 바꾸지 않는다', () => {
  const st = stateWith(reading('2026-12-05', 1814), reading('2026-12-04', 1811));
  const copy = JSON.parse(JSON.stringify(st));
  core.toDailyCsv(st);
  assert.deepEqual(st, copy);
});

test('H10 상태가 아니면 TypeError를 던진다', () => {
  assert.equal(typeof core.toDailyCsv, 'function');
  assert.throws(() => core.toDailyCsv(null), TypeError);
  assert.throws(() => core.toDailyCsv({}), TypeError);
});

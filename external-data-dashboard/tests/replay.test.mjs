// fixture 재생 + 수집기 통합 테스트 (실제 data/ 는 건드리지 않음)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const core = createRequire(import.meta.url)('../core.js');
const fx = (name) => JSON.parse(readFileSync(path.join(root, 'fixtures', name), 'utf8'));

const D1A = fx('normal-d1-a.json');
const D1B = fx('normal-d1-b.json');
const D2 = fx('normal-d2.json');
const RECOVER = fx('recover-d2.json');
const TIMEOUT = fx('timeout.json');
const FAILURES = ['timeout.json', 'auth-401.json', 'rate-429.json', 'offline.json', 'schema-break.json'].map(fx);

// 기대값 비교
function check(state, f) {
  const e = f.expected;
  assert.equal(state.status.freshness, e.freshness, `${f.fixture_id} freshness`);
  assert.equal(state.status.error_code, e.error_code, `${f.fixture_id} error_code`);
  assert.equal(state.daily_readings.length, e.row_count, `${f.fixture_id} row_count`);
  assert.equal(state.current_reading.normalized_value, e.stored_value, `${f.fixture_id} stored_value`);
  assert.equal(state.last_delta, e.delta, `${f.fixture_id} delta`);
  if (e.record_date) assert.equal(state.current_reading.record_date, e.record_date, `${f.fixture_id} record_date`);
}

function baseD1() {
  let s = core.resetEvaluationState();
  s = core.runFixture(s, D1A); check(s, D1A);
  const idA = s.daily_readings[0].record_id;
  s = core.runFixture(s, D1B); check(s, D1B);
  return { s, idA };
}

test('정상 순서: reset → D1-A → D1-B → D2', () => {
  const { s: s1, idA } = baseD1();
  assert.equal(s1.daily_readings[0].record_id, idA, 'D1-B 는 D1-A 와 같은 record_id');
  assert.equal(s1.daily_readings[0].update_count, 2);
  const s2 = core.runFixture(s1, D2);
  check(s2, D2);
  assert.equal(s2.last_delta, 15);
  assert.equal(s2.daily_readings.length, 2);
});

for (const f of FAILURES) {
  test(`실패 보존: ${f.fixture_id}`, () => {
    const { s } = baseD1();
    const after = core.runFixture(s, f);
    check(after, f);
    assert.equal(after.current_reading.normalized_value, 105);
    assert.deepEqual(after.current_reading, s.current_reading, 'current_reading 그대로');
    assert.deepEqual(after.daily_readings, s.daily_readings, '행 그대로');
    assert.equal(after.daily_readings.length, 1);
  });
}

test('회복: TIMEOUT 뒤 RECOVER-D2', () => {
  const { s } = baseD1();
  const t = core.runFixture(s, TIMEOUT);
  assert.equal(t.status.freshness, 'stale');
  assert.equal(t.status.error_code, 'timeout');
  assert.equal(t.daily_readings.length, 1);
  assert.equal(t.current_reading.normalized_value, 105);
  assert.equal(t.current_reading.record_date, '2026-08-24');
  const r = core.runFixture(t, RECOVER);
  check(r, RECOVER);
  assert.equal(r.status.freshness, 'fresh');
  assert.equal(r.status.error_code, 'none');
  assert.equal(r.daily_readings.length, 2);
  const added = r.daily_readings.filter((x) => !t.daily_readings.some((y) => y.record_id === x.record_id));
  assert.equal(added.length, 1, '새 행 정확히 1개');
  assert.equal(added[0].record_date, '2026-08-25');
  assert.equal(r.current_reading.normalized_value, 120);
});

const SAMPLE = {
  title: 'CISA Catalog of Known Exploited Vulnerabilities',
  catalogVersion: '2026.12.01',
  dateReleased: '2026-12-01T18:00:00.000Z',
  count: 3,
  vulnerabilities: [
    { cveID: 'CVE-2026-0003', vendorProject: 'VendorA', product: 'P1', vulnerabilityName: 'A', dateAdded: '2026-12-01', dueDate: '2026-12-08', knownRansomwareCampaignUse: 'Known' },
    { cveID: 'CVE-2026-0002', vendorProject: 'VendorA', product: 'P2', vulnerabilityName: 'B', dateAdded: '2026-11-20', dueDate: '2026-12-11', knownRansomwareCampaignUse: 'Unknown' },
    { cveID: 'CVE-2020-0001', vendorProject: 'VendorB', product: 'P3', vulnerabilityName: 'C', dateAdded: '2021-11-03', dueDate: '2022-05-03', knownRansomwareCampaignUse: 'Unknown' }
  ]
};

test('normalizeKev: 정상 / 문자열 count / 배열 없음 / 건수 불일치', () => {
  const at = '2026-12-02T00:07:00.000Z';
  const r = core.normalizeKev(SAMPLE, at);
  assert.equal(r.normalized_value, 3);
  assert.equal(r.unit, '건');
  assert.equal(r.signal_id, core.SIGNAL_ID);
  assert.equal(r.source_url, core.SOURCE_URL);
  assert.equal(r.source_time, '2026-12-01T18:00:00.000Z');
  assert.equal(r.record_date, '2026-12-02');
  assert.throws(() => core.normalizeKev({ ...SAMPLE, count: '3' }, at), TypeError);
  const { vulnerabilities, ...noList } = SAMPLE;
  assert.throws(() => core.normalizeKev(noList, at), TypeError);
  assert.throws(() => core.normalizeKev({ ...SAMPLE, count: 4 }, at), TypeError);
});

test('computeKevIndicators: 랜섬웨어·최근 7일·기한 임박·벤더', () => {
  const i = core.computeKevIndicators(SAMPLE, '2026-12-02');
  assert.equal(i.catalog_version, '2026.12.01');
  assert.equal(i.ransomware_known, 1);
  assert.equal(i.added_last_7d, 1);
  assert.equal(i.due_within_7d, 1);
  assert.equal(i.recent[0].cveID, 'CVE-2026-0003');
  assert.deepEqual(i.top_vendors[0], { vendor: 'VendorA', count: 2 });
});

// ---- 수집기 통합 테스트 ----

let handler = (req, res) => { res.statusCode = 500; res.end(); };
function startServer() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => handler(req, res));
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
}

function runCollector(url, dataDir) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(root, 'scripts', 'collect.mjs')], {
      env: { ...process.env, T04_SOURCE_URL: url, T04_DATA_DIR: dataDir, T04_DEADLINE_MS: '300' },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, out, err }));
  });
}

const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));

test('수집기 통합: 성공 → 429 → 401 → 형식 오류 → 시간 초과 → 오프라인', async (t) => {
  const srv = await startServer();
  const dir = mkdtempSync(path.join(os.tmpdir(), 't04-'));
  const url = `http://127.0.0.1:${srv.address().port}/kev.json`;
  const daily = path.join(dir, 'daily.json');
  const pending = new Set();
  t.after(() => {
    for (const r of pending) r.destroy();
    srv.close();
    rmSync(dir, { recursive: true, force: true });
  });

  let rawPath;
  let rawBefore;
  let good;

  await t.test('(a) 200 정상', async () => {
    handler = (req, res) => {
      assert.equal(req.headers.accept, 'application/json');
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(SAMPLE));
    };
    const r = await runCollector(url, dir);
    assert.equal(r.code, 0, r.err);
    const s = readJson(daily);
    assert.equal(s.daily_readings.length, 1);
    assert.deepEqual(s.status, { freshness: 'fresh', error_code: 'none' });
    assert.equal(s.current_reading.normalized_value, 3);
    assert.equal(s.current_indicators.ransomware_known, 1);
    assert.equal(s.daily_readings[0].indicators.catalog_version, '2026.12.01');
    assert.equal(s.current_reading.source_url, core.SOURCE_URL);
    assert.ok(s.last_live_attempt_at);
    const date = s.current_reading.record_date;
    assert.equal(s.daily_readings[0].raw_ref, `data/raw/${date}.json`);
    rawPath = path.join(dir, 'raw', `${date}.json`);
    assert.ok(existsSync(rawPath));
    const raw = readJson(rawPath);
    assert.deepEqual(raw.body, SAMPLE);
    assert.equal(raw.http_status, 200);
    assert.equal(raw.source_url, core.SOURCE_URL);
    rawBefore = readFileSync(rawPath, 'utf8');
    good = s;
  });

  // 실패 공통 확인: 행·값·원자료 그대로
  async function expectStale(code, httpStatus) {
    const r = await runCollector(url, dir);
    assert.equal(r.code, 0, r.err);
    const s = readJson(daily);
    assert.deepEqual(s.status, { freshness: 'stale', error_code: code });
    assert.equal(s.daily_readings.length, 1);
    assert.deepEqual(s.daily_readings, good.daily_readings);
    assert.deepEqual(s.current_reading, good.current_reading);
    assert.equal(readFileSync(rawPath, 'utf8'), rawBefore);
    assert.equal(s.last_run.http_status, httpStatus);
    assert.equal(s.last_live_attempt_at, s.last_run.virtual_now);
    return s;
  }

  await t.test('(b) 429 → rate_limit', async () => {
    handler = (req, res) => { res.writeHead(429, { 'retry-after': '60' }); res.end('{}'); };
    const s = await expectStale('rate_limit', 429);
    assert.equal(s.last_run.retry_after_seconds, 60);
  });

  await t.test('(c) 401 → auth', async () => {
    handler = (req, res) => { res.writeHead(401); res.end('{}'); };
    await expectStale('auth', 401);
  });

  await t.test('(d) 200 형식 오류 → schema_error', async () => {
    handler = (req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ ...SAMPLE, count: 'x' }));
    };
    await expectStale('schema_error', 200);
  });

  await t.test('(d2) 200 JSON 아님 → schema_error', async () => {
    handler = (req, res) => { res.end('<html>not json</html>'); };
    await expectStale('schema_error', 200);
  });

  await t.test('(e) 응답 지연 → timeout', async () => {
    handler = (req, res) => {
      pending.add(res);
      setTimeout(() => { if (!res.destroyed) res.end(JSON.stringify(SAMPLE)); pending.delete(res); }, 2000);
    };
    await expectStale('timeout', null);
  });

  await t.test('(f) 닫힌 포트 → offline', async () => {
    const tmp = await startServer();
    const port = tmp.address().port;
    await new Promise((r) => tmp.close(r));
    const r = await runCollector(`http://127.0.0.1:${port}/kev.json`, dir);
    assert.equal(r.code, 0, r.err);
    const s = readJson(daily);
    assert.deepEqual(s.status, { freshness: 'stale', error_code: 'offline' });
    assert.deepEqual(s.daily_readings, good.daily_readings);
    assert.equal(readFileSync(rawPath, 'utf8'), rawBefore);
  });
});

test('수집기: 다른 signal_id 기록은 비우고 시작', async () => {
  const srv = await startServer();
  const dir = mkdtempSync(path.join(os.tmpdir(), 't04-sig-'));
  try {
    const old = core.resetEvaluationState();
    old.daily_readings.push({ signal_id: 'usd-krw', record_date: '2026-12-03', normalized_value: 1468, unit: 'KRW' });
    old.current_reading = { signal_id: 'usd-krw' };
    writeFileSync(path.join(dir, 'daily.json'), JSON.stringify(old));
    handler = (req, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(SAMPLE)); };
    const r = await runCollector(`http://127.0.0.1:${srv.address().port}/kev.json`, dir);
    assert.equal(r.code, 0, r.err);
    const s = readJson(path.join(dir, 'daily.json'));
    assert.equal(s.daily_readings.length, 1);
    assert.equal(s.daily_readings[0].signal_id, core.SIGNAL_ID);
  } finally {
    srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

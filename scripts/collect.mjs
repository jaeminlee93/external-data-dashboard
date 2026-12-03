// 매일 CISA KEV 카탈로그를 받아 data/daily.json 을 갱신하는 수집기
import { createRequire } from 'node:module';
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const core = createRequire(import.meta.url)('../core.js');
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// 테스트 전용 환경변수 (기본값 = 실제 공개 API)
const FETCH_URL = process.env.T04_SOURCE_URL || core.SOURCE_URL;
const DATA_DIR = process.env.T04_DATA_DIR || path.join(repoRoot, 'data');
const DEADLINE_MS = Number(process.env.T04_DEADLINE_MS) > 0 ? Number(process.env.T04_DEADLINE_MS) : core.LIVE_DEADLINE_MS;
const DAILY_PATH = path.join(DATA_DIR, 'daily.json');

// 원자적 쓰기: 임시 파일에 쓴 뒤 rename
async function writeJsonAtomic(file, obj, compact = false) {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, (compact ? JSON.stringify(obj) : JSON.stringify(obj, null, 2)) + '\n', 'utf8');
  await rename(tmp, file);
}

async function loadState() {
  try {
    return JSON.parse(await readFile(DAILY_PATH, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return core.resetEvaluationState(); // 파일 없음 → 초기 상태
    throw e;
  }
}

// Retry-After 헤더 → 초 (숫자 또는 HTTP 날짜)
function retryAfterSeconds(v) {
  if (v == null || v === '') return null;
  const n = Number(v);
  if (Number.isFinite(n)) return n;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : Math.max(0, Math.round((t - Date.now()) / 1000));
}

// 외부 호출: 성공이면 { reading, body, status }, 실패면 { code, meta }
async function fetchReading(fetchedAt) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), DEADLINE_MS);
  let res;
  let text;
  try {
    res = await fetch(FETCH_URL, { headers: { accept: 'application/json' }, signal: ctrl.signal });
    const code = core.classifyHttpStatus(res.status);
    if (code) {
      ctrl.abort(); // 본문은 읽지 않음
      return { code, meta: { http_status: res.status, retry_after_seconds: retryAfterSeconds(res.headers.get('retry-after')) } };
    }
    text = await res.text();
  } catch (e) {
    const status = res ? res.status : null;
    if (e && e.name === 'AbortError') return { code: 'timeout', meta: { http_status: status } };
    return { code: 'offline', meta: { http_status: status } };
  } finally {
    clearTimeout(timer);
  }
  let body;
  try {
    body = JSON.parse(text);
  } catch (_) {
    return { code: 'schema_error', meta: { http_status: res.status } };
  }
  try {
    return { reading: core.normalizeKev(body, fetchedAt), body, status: res.status };
  } catch (_) {
    return { code: 'schema_error', meta: { http_status: res.status } };
  }
}

// 추적 대상(signal_id)이 다른 이전 상태는 이어받지 않는다 (주제 변경 시 섞임 방지)
function sameSignalOrReset(state) {
  const rows = Array.isArray(state.daily_readings) ? state.daily_readings : [];
  const other = rows.some((x) => x.signal_id !== core.SIGNAL_ID) ||
    (state.current_reading && state.current_reading.signal_id !== core.SIGNAL_ID);
  if (other) {
    console.log(`이전 추적 대상 기록을 비웁니다 (현재 대상: ${core.SIGNAL_ID})`);
    return core.resetEvaluationState();
  }
  return state;
}

async function main() {
  let state = sameSignalOrReset(await loadState());
  const fetchedAt = new Date().toISOString();
  const r = await fetchReading(fetchedAt);
  let summary;
  if (r.reading) {
    const date = r.reading.record_date;
    const rawRef = `data/raw/${date}.json`;
    // 원자료 스냅샷 (같은 날짜는 덮어씀)
    await writeJsonAtomic(path.join(DATA_DIR, 'raw', `${date}.json`), {
      source_url: core.SOURCE_URL,
      fetched_at: fetchedAt,
      http_status: r.status,
      body: r.body
    }, true);
    const indicators = core.computeKevIndicators(r.body, date);
    state = core.applySuccessfulReading(state, r.reading, { raw_ref: rawRef, virtual_now: fetchedAt, indicators });
    summary = `수집 성공: ${date} KEV ${r.reading.normalized_value}건 (행 ${state.daily_readings.length}개)`;
  } else {
    state = core.applyError(state, r.code, { ...r.meta, virtual_now: fetchedAt });
    const last = state.current_reading ? state.current_reading.normalized_value : '없음';
    summary = `수집 실패: ${r.code} (HTTP ${r.meta.http_status ?? '-'}), 마지막 정상값 ${last} 유지`;
  }
  state.last_live_attempt_at = fetchedAt;
  await writeJsonAtomic(DAILY_PATH, state);
  console.log(summary);
}

main().catch((e) => {
  // 로컬 오류만 종료 코드 1
  console.error('수집기 내부 오류:', e && e.stack ? e.stack : e);
  process.exit(1);
});

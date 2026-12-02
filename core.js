/*
 * core.js — 정규화·검증·일별 저장·실패 처리 공통 함수
 * GitHub Actions 수집기(Node)와 브라우저 fixture 재생이 이 파일 하나를 함께 씁니다.
 * 공개 fixture 계약 1.1.0의 adapter-reset.example.js 상태 전이를 따릅니다.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.T04Core = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const SIGNAL_ID = 'usd-krw';
  const UNIT = 'KRW';
  const SOURCE_NAME = 'Frankfurter (유럽중앙은행 기준환율)';
  const SOURCE_URL = 'https://api.frankfurter.dev/v1/latest?base=USD&symbols=KRW';
  const RECORD_TIMEZONE = 'Asia/Seoul';
  const LIVE_DEADLINE_MS = 10000;

  const NORMALIZED_KEYS = Object.freeze([
    'signal_id', 'normalized_value', 'unit', 'source_name', 'source_url',
    'source_time', 'fetched_at', 'record_timezone', 'record_date'
  ]);
  const ERROR_CODES = Object.freeze(['timeout', 'auth', 'rate_limit', 'offline', 'schema_error']);

  function clone(v) { return JSON.parse(JSON.stringify(v)); }

  function kstDate(iso) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) throw new TypeError('fetched_at must be a valid date-time');
    const p = Object.fromEntries(new Intl.DateTimeFormat('en', {
      timeZone: RECORD_TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit'
    }).formatToParts(d).map((x) => [x.type, x.value]));
    return `${p.year}-${p.month}-${p.day}`;
  }

  function validateNormalizedReading(r) {
    if (!r || typeof r !== 'object' || Array.isArray(r)) throw new TypeError('reading must be an object');
    const a = Object.keys(r).sort();
    const e = [...NORMALIZED_KEYS].sort();
    if (a.length !== e.length || a.some((k, i) => k !== e[i])) throw new TypeError('reading keys mismatch');
    if (typeof r.signal_id !== 'string' || !/^[a-z0-9][a-z0-9._-]*$/.test(r.signal_id) || r.signal_id.length > 100) {
      throw new TypeError('signal_id is invalid');
    }
    if (typeof r.normalized_value !== 'number' || !Number.isFinite(r.normalized_value)) {
      throw new TypeError('normalized_value must be a finite number');
    }
    for (const f of ['unit', 'source_name']) {
      if (typeof r[f] !== 'string' || r[f].trim() === '') throw new TypeError(`${f} must be a non-empty string`);
    }
    let u;
    try { u = new URL(r.source_url); } catch (_) { throw new TypeError('source_url must be an absolute URL'); }
    if (u.protocol !== 'https:') throw new TypeError('source_url must use HTTPS');
    if (r.source_time !== null && (typeof r.source_time !== 'string' || Number.isNaN(new Date(r.source_time).getTime()))) {
      throw new TypeError('source_time must be a date-time or null');
    }
    if (Number.isNaN(new Date(r.fetched_at).getTime())) throw new TypeError('fetched_at must be a date-time');
    if (r.record_timezone !== RECORD_TIMEZONE) throw new TypeError('record_timezone must be Asia/Seoul');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(r.record_date) || r.record_date !== kstDate(r.fetched_at)) {
      throw new TypeError('record_date must be the Asia/Seoul date of fetched_at');
    }
    return true;
  }

  function validateStatus(s) {
    if (!s || typeof s !== 'object') return false;
    if (s.freshness === 'fresh') return s.error_code === 'none';
    if (s.freshness === 'stale') return ERROR_CODES.includes(s.error_code);
    return false;
  }

  function resetEvaluationState() {
    return {
      schema_version: 'aleph-t04-evaluation-state-v1',
      daily_readings: [],
      current_reading: null,
      status: null,
      last_delta: null,
      last_comparison: { state: 'insufficient', direction: null, magnitude: null, unit: null },
      last_run: null,
      sequence: 0
    };
  }

  function recordIdFor(r) { return `${r.signal_id}-${r.record_date}`; }

  /* 전일 대비: 같은 signal의 바로 앞 날짜 저장값과 비교합니다. 부호 있는 값 = 현재 - 이전 */
  function comparisonFor(rows, cur) {
    const prev = rows
      .filter((x) => x.signal_id === cur.signal_id && x.record_date < cur.record_date)
      .sort((a, b) => b.record_date.localeCompare(a.record_date))[0];
    if (!prev) return { state: 'insufficient', direction: null, magnitude: null, unit: null };
    if (prev.unit !== cur.unit) return { state: 'unit_mismatch', direction: null, magnitude: null, unit: null };
    const signed = roundValue(cur.normalized_value - prev.normalized_value);
    return {
      state: 'comparable',
      direction: signed > 0 ? 'increase' : signed < 0 ? 'decrease' : 'unchanged',
      magnitude: Math.abs(signed),
      signed,
      unit: cur.unit,
      previous_record_date: prev.record_date,
      previous_value: prev.normalized_value
    };
  }

  /* 부동소수 오차를 없애기 위해 소수 넷째 자리로 맞춥니다(환율 원자료 정밀도와 같음). */
  function roundValue(v) { return Math.round(v * 10000) / 10000; }

  /* 같은 signal_id + record_date 는 한 행만 갱신하고, 다음 날짜는 새 행을 만듭니다. */
  function applySuccessfulReading(input, reading, meta) {
    meta = meta || {};
    validateNormalizedReading(reading);
    const st = clone(input);
    const i = st.daily_readings.findIndex((x) => x.signal_id === reading.signal_id && x.record_date === reading.record_date);
    const old = i >= 0 ? st.daily_readings[i] : null;
    const row = {
      record_id: old ? old.record_id : recordIdFor(reading),
      signal_id: reading.signal_id,
      record_date: reading.record_date,
      normalized_value: reading.normalized_value,
      unit: reading.unit,
      first_fetched_at: old ? old.first_fetched_at : reading.fetched_at,
      last_fetched_at: reading.fetched_at,
      update_count: old ? (old.update_count || 1) + 1 : 1,
      raw_ref: meta.raw_ref || null,
      reading: clone(reading)
    };
    if (i >= 0) st.daily_readings[i] = row; else st.daily_readings.push(row);
    st.daily_readings.sort((a, b) => a.record_date.localeCompare(b.record_date));
    st.current_reading = clone(reading);
    st.status = { freshness: 'fresh', error_code: 'none' };
    st.last_comparison = comparisonFor(st.daily_readings, row);
    st.last_delta = st.last_comparison.magnitude;
    st.sequence += 1;
    st.last_run = {
      fixture_id: meta.fixture_id || null,
      virtual_now: meta.virtual_now || reading.fetched_at,
      outcome: 'success', error_code: 'none', retry_after_seconds: null
    };
    return st;
  }

  /* 실패는 저장된 행과 마지막 정상값을 건드리지 않고 상태만 stale 로 바꿉니다. */
  function applyError(input, code, meta) {
    meta = meta || {};
    if (!ERROR_CODES.includes(code)) throw new TypeError(`unsupported error code: ${code}`);
    const st = clone(input);
    st.status = { freshness: 'stale', error_code: code };
    st.sequence += 1;
    st.last_run = {
      fixture_id: meta.fixture_id || null,
      virtual_now: meta.virtual_now || null,
      outcome: 'error', error_code: code,
      retry_after_seconds: meta.retry_after_seconds == null ? null : meta.retry_after_seconds,
      http_status: meta.http_status == null ? null : meta.http_status
    };
    return st;
  }

  /* HTTP 상태 → 오류 코드. 2xx 는 null(성공 후보)을 돌려줍니다. */
  function classifyHttpStatus(status) {
    if (status === 401 || status === 403) return 'auth';
    if (status === 429) return 'rate_limit';
    if (status >= 200 && status < 300) return null;
    return 'schema_error';
  }

  function runFixture(input, fx) {
    const h = fx.transport.headers || {};
    const meta = {
      fixture_id: fx.fixture_id,
      virtual_now: fx.virtual_now,
      retry_after_seconds: h['retry-after'] ? Number(h['retry-after']) : null,
      http_status: fx.transport.status
    };
    if (fx.transport.mode === 'timeout' || fx.transport.delay_ms > fx.transport.deadline_ms) {
      return applyError(input, 'timeout', meta);
    }
    if (fx.transport.mode === 'offline') return applyError(input, 'offline', meta);
    const code = classifyHttpStatus(fx.transport.status);
    if (code) return applyError(input, code, meta);
    try { return applySuccessfulReading(input, fx.payload, meta); }
    catch (_) { return applyError(input, 'schema_error', meta); }
  }

  /* ECB 기준환율은 Frankfurt 시각 16:00 무렵 고시됩니다. 기준일을 그 시각의 UTC ISO 로 바꿉니다. */
  function ecbPublishTime(dateStr) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) throw new TypeError('source date invalid');
    const guess = new Date(`${dateStr}T15:00:00Z`);
    const hourInBerlin = Number(new Intl.DateTimeFormat('en', {
      timeZone: 'Europe/Berlin', hour: '2-digit', hourCycle: 'h23'
    }).format(guess));
    const offsetH = hourInBerlin - 15; // CET=1, CEST=2
    return new Date(Date.UTC(+dateStr.slice(0, 4), +dateStr.slice(5, 7) - 1, +dateStr.slice(8, 10), 16 - offsetH)).toISOString();
  }

  /* Frankfurter 원자료 → normalized reading. 형식이 다르면 TypeError(schema_error). */
  function normalizeFrankfurter(raw, fetchedAtIso) {
    if (!raw || typeof raw !== 'object') throw new TypeError('response is not an object');
    if (raw.base !== 'USD') throw new TypeError('base must be USD');
    if (!raw.rates || typeof raw.rates.KRW !== 'number' || !Number.isFinite(raw.rates.KRW)) {
      throw new TypeError('rates.KRW must be a number');
    }
    if (typeof raw.date !== 'string') throw new TypeError('date missing');
    const amount = typeof raw.amount === 'number' ? raw.amount : 1;
    const reading = {
      signal_id: SIGNAL_ID,
      normalized_value: roundValue(raw.rates.KRW / amount),
      unit: UNIT,
      source_name: SOURCE_NAME,
      source_url: SOURCE_URL,
      source_time: ecbPublishTime(raw.date),
      fetched_at: fetchedAtIso,
      record_timezone: RECORD_TIMEZONE,
      record_date: kstDate(fetchedAtIso)
    };
    validateNormalizedReading(reading);
    return reading;
  }

  return {
    SIGNAL_ID, UNIT, SOURCE_NAME, SOURCE_URL, RECORD_TIMEZONE, LIVE_DEADLINE_MS,
    NORMALIZED_KEYS, ERROR_CODES,
    kstDate, validateNormalizedReading, validateStatus, resetEvaluationState,
    comparisonFor, roundValue, applySuccessfulReading, applyError,
    classifyHttpStatus, runFixture, ecbPublishTime, normalizeFrankfurter
  };
});

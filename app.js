/*
 * app.js — 화면 렌더링 전용
 * 상태 전이는 core.js(window.T04Core)만 사용합니다. 여기서는 표시와 대조만 합니다.
 */
(function () {
  'use strict';

  const Core = window.T04Core;
  if (!Core) {
    const box = document.getElementById('live-load-error');
    box.textContent = 'core.js를 불러오지 못했습니다.';
    box.hidden = false;
    return;
  }
  const TZ = 'Asia/Seoul';
  const STEP_DELAY_MS = 250;

  /* 오류 코드 → 표시 문구와 다음 행동 */
  const ERROR_INFO = {
    timeout: { label: '응답 지연 (제한시간 초과)', next: () => '잠시 뒤 다시 시도하세요.' },
    auth: { label: '외부 원천 인증 거절 (401/403)', next: () => '원천의 접근 조건이 바뀌었는지 확인하세요. 이 앱은 로그인이 필요 없습니다.' },
    rate_limit: {
      label: '호출 제한 (429)',
      next: (run) => {
        const s = run && run.retry_after_seconds;
        return s != null ? `${s}초 뒤에 다시 시도하세요. (retry-after: ${s})` : 'retry-after 초 뒤에 다시 시도하세요.';
      }
    },
    offline: { label: '오프라인 (네트워크 없음)', next: () => '인터넷 연결을 확인한 뒤 다시 시도하세요.' },
    schema_error: { label: '응답 형식 변경', next: () => '원천 응답 구조가 바뀌었습니다. 저장하지 않고 마지막 정상값을 유지합니다.' }
  };

  /* ---------- 작은 도우미 ---------- */

  // 안전한 DOM 생성 (innerHTML 사용 안 함)
  function el(tag, attrs, children) {
    const n = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v == null || v === false) continue;
        if (k === 'class') n.className = v;
        else if (k === 'text') n.textContent = v;
        else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
        else n.setAttribute(k, v === true ? '' : String(v));
      }
    }
    for (const c of [].concat(children == null ? [] : children)) {
      if (c == null || c === false) continue;
      n.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
    }
    return n;
  }
  function mount(id, ...nodes) {
    const box = document.getElementById(id);
    box.replaceChildren(...nodes.filter(Boolean));
    return box;
  }
  const $ = (id) => document.getElementById(id);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // 'YYYY-MM-DD HH:mm:ss KST'
  function fmtKst(iso) {
    if (!iso) return '없음';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '잘못된 시각';
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
      timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
    }).formatToParts(d).map((x) => [x.type, x.value]));
    return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second} KST`;
  }

  // ECB 고시 시각 설명 (서머타임이면 CEST)
  function ecbNote(iso) {
    const d = new Date(iso);
    const h = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Berlin', hour: '2-digit', hourCycle: 'h23' }).format(d));
    const offset = h - d.getUTCHours();
    const zone = (offset === 2 || offset === -22) ? 'CEST' : 'CET';
    return `(유럽중앙은행 16:00 ${zone} 고시 기준)`;
  }

  function fmtNum(v, minD, maxD) {
    if (typeof v !== 'number' || !Number.isFinite(v)) return String(v);
    return v.toLocaleString('en-US', { minimumFractionDigits: minD, maximumFractionDigits: maxD == null ? minD : maxD });
  }
  const fmtValue = (v) => fmtNum(v, 2);
  // 부호 표시: 플러스 '+', 마이너스 '−'
  function fmtSigned(v, minD, maxD) {
    if (v === 0) return fmtNum(0, minD, maxD);
    return (v > 0 ? '+' : '−') + fmtNum(Math.abs(v), minD, maxD);
  }
  // 앱 자체 반올림 (core와 독립적으로 다시 계산하기 위함)
  const round4 = (v) => Math.round(v * 10000) / 10000;

  function badgeFor(status) {
    if (!status) return { cls: 'badge badge-empty', text: '기록 없음' };
    if (status.freshness === 'fresh') return { cls: 'badge badge-fresh', text: '최신' };
    return { cls: 'badge badge-stale', text: '오래된 값' };
  }
  function setBadge(id, status) {
    const b = $(id);
    const info = badgeFor(status);
    b.className = info.cls;
    b.textContent = info.text;
    b.hidden = false;
  }

  function table(caption, headers, rows) {
    return el('div', { class: 'table-wrap', tabindex: '0', role: 'region', 'aria-label': caption || headers.join(', ') }, [
      el('table', null, [
        caption ? el('caption', { text: caption }) : null,
        el('thead', null, el('tr', null, headers.map((h) => {
          const [text, cls] = Array.isArray(h) ? h : [h];
          return el('th', { scope: 'col', class: cls, text });
        }))),
        el('tbody', null, rows)
      ])
    ]);
  }
  function td(content, cls) {
    return el('td', { class: cls }, content);
  }
  function kv(pairs) {
    return el('dl', { class: 'kv' }, pairs.map(([k, v]) => el('div', null, [el('dt', { text: k }), el('dd', null, v)])));
  }

  /* 현재 값 카드 (실제·합성 공용) */
  function readingCard(reading, status, opts) {
    const stale = status && status.freshness === 'stale';
    const unit = reading.unit;
    const value = el('div', { class: 'hero-value' + (stale ? ' is-stale' : '') }, [
      opts.live ? el('span', { class: 'hero-prefix', text: '1 USD =' }) : null,
      el('span', { class: 'hero-num', text: fmtValue(reading.normalized_value) }),
      el('span', { class: 'hero-unit', text: unit }),
      stale ? el('span', { class: 'tag tag-stale', text: '오래된 값' }) : null
    ]);
    let srcTime;
    if (reading.source_time) {
      srcTime = [fmtKst(reading.source_time), opts.live ? el('span', { class: 'small', text: ecbNote(reading.source_time) }) : null];
    } else {
      srcTime = el('span', { class: 'muted', text: '원천 시각 없음' });
    }
    let src;
    try {
      const u = new URL(reading.source_url);
      src = [el('span', { text: reading.source_name }), el('span', { class: 'small' },
        u.protocol === 'https:'
          ? el('a', { href: u.href, target: '_blank', rel: 'noopener noreferrer', text: u.href })
          : u.href)];
    } catch (_) {
      src = reading.source_name;
    }
    return [
      value,
      kv([
        ['값', fmtValue(reading.normalized_value)],
        ['단위', unit],
        ['출처', src],
        ['출처 시각', srcTime],
        ['조회 시각', fmtKst(reading.fetched_at)],
        ['기준 시간대', 'Asia/Seoul (KST, UTC+9)'],
        ['기록 날짜', reading.record_date]
      ])
    ];
  }

  function errorBox(status, run, retryButton) {
    if (!status || status.freshness !== 'stale') return null;
    const info = ERROR_INFO[status.error_code] || { label: status.error_code, next: () => '' };
    return el('div', { class: 'alert alert-warn', role: 'status' }, [
      el('strong', { text: `실패 유형: ${info.label}` }),
      el('span', { text: info.next(run) }),
      el('span', { class: 'small', text: '저장된 값은 마지막 정상값 그대로입니다.' }),
      retryButton ? el('div', { class: 'actions' }, retryButton) : null
    ]);
  }

  /* =========================================================
   * 탭 1: 실제 데이터
   * ========================================================= */
  let liveLoading = false;

  // raw_ref 를 같은 출처의 상대 경로로만 허용
  function rawUrl(ref) {
    if (typeof ref !== 'string' || ref === '' || /^[a-z][a-z0-9+.-]*:/i.test(ref) || ref.startsWith('//') || ref.includes('..')) return null;
    if (ref.startsWith('./')) return ref;
    if (ref.startsWith('/')) return '.' + ref;
    return './' + ref;
  }

  async function loadLive() {
    if (liveLoading) return;
    liveLoading = true;
    const btn = $('live-reload');
    btn.disabled = true;
    btn.textContent = '불러오는 중…';
    $('live-load-error').hidden = true;
    try {
      const res = await fetch('./data/daily.json', { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const st = await res.json();
      if (!st || !Array.isArray(st.daily_readings)) throw new Error('형식이 다릅니다');
      renderLive(st);
    } catch (e) {
      const box = $('live-load-error');
      box.textContent = `data/daily.json을 불러오지 못했습니다 (${e.message}). 잠시 뒤 다시 불러오기를 누르세요.`;
      box.hidden = false;
      renderLiveUnavailable();
    } finally {
      liveLoading = false;
      btn.disabled = false;
      btn.textContent = '다시 불러오기';
    }
  }

  function renderLiveUnavailable() {
    $('live-badge').hidden = true;
    const msg = () => el('p', { class: 'muted', text: '데이터를 불러오지 못했습니다.' });
    mount('live-reading', msg());
    mount('live-compare', msg());
    mount('live-attempt', msg());
    mount('live-note', msg());
    mount('live-rows', msg());
    mount('live-raw', msg());
  }

  function renderLive(st) {
    const rows = [...st.daily_readings].sort((a, b) => a.record_date.localeCompare(b.record_date));
    const cur = st.current_reading;

    // 1. 현재 값
    if (!cur) {
      $('live-badge').hidden = true;
      mount('live-reading', el('div', { class: 'empty' }, [
        el('strong', { text: '아직 첫 수집 전입니다' }),
        el('span', { class: 'small', text: 'GitHub Actions가 하루 한 번 값을 가져오면 여기에 표시됩니다.' })
      ]));
    } else {
      setBadge('live-badge', st.status);
      const nodes = readingCard(cur, st.status, { live: true });
      // 실패 상세는 '마지막 수집 시도' 카드에 있고, 여기서는 유형만 짧게 표시
      const stale = st.status && st.status.freshness === 'stale';
      const info = stale ? (ERROR_INFO[st.status.error_code] || { label: st.status.error_code }) : null;
      mount('live-reading', stale ? el('p', { class: 'alert alert-warn', role: 'status', text: `수집 실패: ${info.label} · 마지막 정상값을 표시합니다.` }) : null, ...nodes);
    }

    // 2. 전일 대비
    renderLiveCompare(st, rows);

    // 5. 마지막 수집 시도
    renderLiveAttempt(st);

    // 6. 플랫폼 기록용
    mount('live-note', cur ? el('dl', { class: 'kv kv-compact' }, [
      ['source_url', el('code', { text: cur.source_url })],
      ['source_time', el('code', { text: cur.source_time || 'null' })],
      ['normalized_value', el('code', { text: String(cur.normalized_value) })],
      ['unit', el('code', { text: cur.unit })]
    ].map(([k, v]) => el('div', null, [el('dt', { text: k }), el('dd', null, v)])))
      : el('p', { class: 'muted', text: '첫 수집 뒤 표시됩니다.' }));

    // 3. 일별 기록
    if (!rows.length) {
      mount('live-rows', el('p', { class: 'muted', text: '아직 저장된 행이 없습니다.' }));
    } else {
      mount('live-rows', table('같은 날짜는 한 행만 갱신, 다음 날짜는 새 행', [
        '기록 날짜', ['값', 'num'], '단위', '출처 시각', '처음 조회', '마지막 조회', ['갱신 횟수', 'num'], 'record_id'
      ], rows.map((r) => el('tr', null, [
        td(r.record_date),
        td(fmtValue(r.normalized_value), 'num'),
        td(r.unit),
        td(r.reading && r.reading.source_time ? fmtKst(r.reading.source_time) : '없음', 'time'),
        td(fmtKst(r.first_fetched_at), 'time'),
        td(fmtKst(r.last_fetched_at), 'time'),
        td(String(r.update_count), 'num'),
        td(el('code', { text: r.record_id }))
      ]))));
    }

    // 4. 원본 대조
    renderLiveRaw(rows);
  }

  function renderLiveCompare(st, rows) {
    const c = st.last_comparison;
    const out = [];
    if (c && c.state === 'comparable') {
      const word = c.direction === 'increase' ? '상승' : c.direction === 'decrease' ? '하락' : null;
      out.push(el('p', { class: 'delta' + (c.direction === 'increase' ? ' delta-up' : c.direction === 'decrease' ? ' delta-down' : '') },
        word ? `${fmtSigned(c.signed, 2, 4)} ${c.unit} (${word})` : '변동 없음'));
      const curRow = rows.find((r) => r.record_date > c.previous_record_date && st.current_reading && r.record_date === st.current_reading.record_date) || rows[rows.length - 1];
      out.push(el('p', { class: 'formula' }, [
        '현재 저장값 − 이전 날짜 저장값 = ',
        `${fmtNum(curRow.normalized_value, 2, 4)} (${curRow.record_date}) − ${fmtNum(c.previous_value, 2, 4)} (${c.previous_record_date}) = ${fmtSigned(c.signed, 2, 4)} ${c.unit}`
      ]));
    } else if (c && c.state === 'unit_mismatch') {
      out.push(el('p', { class: 'muted', text: '이전 기록과 단위가 달라 비교하지 않습니다.' }));
    } else {
      out.push(el('p', { class: 'muted', text: '비교할 이전 날짜 기록이 아직 없습니다 (둘째 날 수집 후 표시)' }));
    }

    // 저장값으로 독립 재계산
    if (rows.length >= 2) {
      const last = rows[rows.length - 1];
      const prev = rows[rows.length - 2];
      const mine = round4(last.normalized_value - prev.normalized_value);
      const theirs = c && c.state === 'comparable' ? c.signed : null;
      const ok = theirs !== null && mine === theirs;
      out.push(el('p', { class: 'small' }, [
        `저장값으로 다시 계산: ${fmtNum(last.normalized_value, 2, 4)} − ${fmtNum(prev.normalized_value, 2, 4)} = ${fmtSigned(mine, 2, 4)} `,
        el('span', { class: 'tag ' + (ok ? 'tag-ok' : 'tag-bad'), text: ok ? '일치' : '불일치' })
      ]));
    } else {
      out.push(el('p', { class: 'small', text: '저장값으로 다시 계산: 저장된 날짜가 둘 이상일 때 표시' }));
    }
    mount('live-compare', ...out);
  }

  function renderLiveAttempt(st) {
    const run = st.last_run;
    const outcomeText = !run ? '기록 없음' : run.outcome === 'success' ? '성공' : '실패';
    const pairs = [
      ['시도 시각', fmtKst(st.last_live_attempt_at)],
      ['결과', outcomeText],
      ['상태', st.status ? `${st.status.freshness} / ${st.status.error_code}` : '없음']
    ];
    if (run && run.http_status != null) pairs.push(['HTTP 상태', String(run.http_status)]);
    mount('live-attempt', kv(pairs), errorBox(st.status, run, null));
  }

  async function renderLiveRaw(rows) {
    if (!rows.length) {
      mount('live-raw', el('p', { class: 'muted', text: '아직 대조할 기록이 없습니다.' }));
      return;
    }
    mount('live-raw', el('p', { class: 'muted', text: '원본 파일 불러오는 중…' }));
    const results = await Promise.all(rows.map(async (r) => {
      const url = rawUrl(r.raw_ref);
      if (!url) return { row: r, error: '원본 경로 없음' };
      try {
        const res = await fetch(url, { cache: 'no-store' });
        if (!res.ok) return { row: r, error: `원본 없음 (HTTP ${res.status})` };
        return { row: r, raw: await res.json(), url };
      } catch (e) {
        return { row: r, error: '원본을 불러오지 못함' };
      }
    }));

    const trs = results.map(({ row, raw, error }) => {
      const shown = fmtValue(row.normalized_value);
      if (error) {
        return el('tr', null, [td(row.record_date), td(el('span', { class: 'muted', text: error }), 'num'),
          td(String(row.normalized_value), 'num'), td(shown, 'num'), td(el('span', { class: 'tag tag-bad', text: '원본 없음' }))]);
      }
      const body = raw && raw.body;
      const krw = body && body.rates ? body.rates.KRW : undefined;
      const amount = body && typeof body.amount === 'number' ? body.amount : 1;
      const rawOk = typeof krw === 'number' && round4(krw / amount) === row.normalized_value;
      const shownOk = Number(shown.replace(/,/g, '')) === Math.round(row.normalized_value * 100) / 100;
      const ok = rawOk && shownOk;
      return el('tr', null, [
        td(row.record_date),
        td(typeof krw === 'number' ? String(krw) + (amount !== 1 ? ` (÷${amount})` : '') : '없음', 'num'),
        td(String(row.normalized_value), 'num'),
        td(shown, 'num'),
        td(el('span', { class: 'tag ' + (ok ? 'tag-ok' : 'tag-bad'), text: ok ? '일치' : '불일치' }))
      ]);
    });

    const details = results.map(({ row, raw, url, error }) => el('details', null, [
      el('summary', { text: `원본 JSON · ${row.record_date}` + (url ? ` (${url})` : '') }),
      error ? el('pre', { text: error }) : el('pre', { text: JSON.stringify(raw, null, 2) })
    ]));

    mount('live-raw',
      table('화면 표시값은 저장값을 소수 둘째 자리로 맞춘 값', [
        '기록 날짜', ['원본 응답 rates.KRW', 'num'], ['저장값 normalized_value', 'num'], ['화면 표시값', 'num'], '일치 여부'
      ], trs),
      el('div', null, details));
  }

  /* =========================================================
   * 탭 2: 장애 시험(합성) — 상태는 이 변수에만 있습니다
   * ========================================================= */
  const FIXTURE_FILES = {
    'T04-NORMAL-D1-A': 'normal-d1-a.json',
    'T04-NORMAL-D1-B': 'normal-d1-b.json',
    'T04-NORMAL-D2': 'normal-d2.json',
    'T04-TIMEOUT': 'timeout.json',
    'T04-AUTH-401': 'auth-401.json',
    'T04-RATE-429': 'rate-429.json',
    'T04-OFFLINE': 'offline.json',
    'T04-SCHEMA-BREAK': 'schema-break.json',
    'T04-RECOVER-D2': 'recover-d2.json'
  };
  const BASE = ['T04-NORMAL-D1-A', 'T04-NORMAL-D1-B'];
  const SCENARIOS = {
    success: { steps: [...BASE, 'T04-NORMAL-D2'] },
    timeout: { steps: [...BASE, 'T04-TIMEOUT'], failure: 'T04-TIMEOUT' },
    auth: { steps: [...BASE, 'T04-AUTH-401'], failure: 'T04-AUTH-401' },
    rate_limit: { steps: [...BASE, 'T04-RATE-429'], failure: 'T04-RATE-429' },
    offline: { steps: [...BASE, 'T04-OFFLINE'], failure: 'T04-OFFLINE' },
    schema_error: { steps: [...BASE, 'T04-SCHEMA-BREAK'], failure: 'T04-SCHEMA-BREAK' },
    recovery: { steps: [...BASE, 'T04-TIMEOUT'], failure: 'T04-TIMEOUT', retryWith: 'T04-RECOVER-D2' }
  };

  const fixtures = {};      // fixture_id → { fx, file, sha, bytes }
  let fixturesReady = null;  // Promise
  let test = freshTest();
  let runToken = 0;

  function freshTest() {
    return { state: Core.resetEvaluationState(), scenario: null, steps: [], running: false, awaitingRetry: false, recovered: false };
  }

  function toHex(buf) {
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  function loadFixtures() {
    if (fixturesReady) return fixturesReady;
    const hasSubtle = !!(window.crypto && window.crypto.subtle && window.isSecureContext);
    fixturesReady = (async () => {
      let manifest = null;
      try {
        const m = await fetch('./fixtures/fixture-manifest.json');
        if (m.ok) manifest = await m.json();
      } catch (_) { /* 없어도 진행 */ }
      const canon = {};
      if (manifest && Array.isArray(manifest.fixtures)) manifest.fixtures.forEach((f) => { canon[f.file] = f.canonical_sha256; });

      await Promise.all(Object.entries(FIXTURE_FILES).map(async ([id, file]) => {
        const res = await fetch('./fixtures/' + file);
        if (!res.ok) throw new Error(`${file}: HTTP ${res.status}`);
        const buf = await res.arrayBuffer();
        const fx = JSON.parse(new TextDecoder('utf-8').decode(buf));
        if (fx.fixture_id !== id) throw new Error(`${file}: fixture_id 불일치`);
        let sha = null;
        if (hasSubtle) {
          try { sha = toHex(await crypto.subtle.digest('SHA-256', buf)); } catch (_) { sha = null; }
        }
        fixtures[id] = { fx, file, sha, bytes: buf.byteLength, canonical: canon[file] || null };
      }));
      renderFixtureInfo(hasSubtle);
    })().catch((e) => {
      const box = $('test-load-error');
      box.textContent = `시험용 fixture를 불러오지 못했습니다 (${e.message}).`;
      box.hidden = false;
      throw e;
    });
    return fixturesReady;
  }

  function renderFixtureInfo(hasSubtle) {
    if (!hasSubtle) {
      $('fx-hash-note').textContent = '이 페이지가 보안 연결(https 또는 localhost)이 아니라 브라우저에서 SHA-256을 계산할 수 없습니다. manifest의 정규화(canonical) 값만 표시합니다.';
    }
    const short = (h) => h ? h.replace(/^sha256-/, '').slice(0, 12) + '…' : '계산 불가';
    const trs = Object.keys(FIXTURE_FILES).map((id) => {
      const f = fixtures[id];
      return el('tr', null, [
        td(el('code', { text: id })),
        td(f.file),
        td(f.fx.description_ko, 'wrap'),
        td(String(f.bytes), 'num'),
        td(el('code', { title: f.sha || '보안 연결에서만 계산됩니다', text: short(f.sha) })),
        td(el('code', { title: f.canonical || '', text: short(f.canonical) }))
      ]);
    });
    mount('test-fixtures', table(null, ['fixture_id', '파일', '설명', ['바이트', 'num'], '파일 SHA-256', 'manifest canonical'], trs));
  }

  // 한 단계 실행 → 결과 기록
  function applyStep(id, isRetry) {
    const f = fixtures[id];
    const before = test.state;
    test.state = Core.runFixture(test.state, f.fx);
    const s = test.state;
    const curRow = s.current_reading
      ? s.daily_readings.find((r) => r.record_date === s.current_reading.record_date && r.signal_id === s.current_reading.signal_id)
      : null;
    const actual = {
      freshness: s.status ? s.status.freshness : null,
      error_code: s.status ? s.status.error_code : null,
      row_count: s.daily_readings.length,
      stored_value: s.current_reading ? s.current_reading.normalized_value : null,
      delta: s.last_delta == null ? null : s.last_delta,
      record_date: s.current_reading ? s.current_reading.record_date : null,
      record_id: curRow ? curRow.record_id : null
    };
    const exp = f.fx.expected;
    const fails = [];
    for (const k of ['freshness', 'error_code', 'row_count', 'stored_value', 'delta']) {
      if (exp[k] !== actual[k]) fails.push(k);
    }
    if (exp.record_date && exp.record_date !== actual.record_date) fails.push('record_date');
    if (exp.same_record_id_as) {
      const ref = test.steps.find((x) => x.fixture_id === exp.same_record_id_as);
      if (!ref || ref.actual.record_id !== actual.record_id) fails.push('same_record_id_as');
    }
    if (exp.preserve_last_good && actual.freshness === 'stale') {
      // 실패 시 저장 행이 그대로인지 확인
      if (JSON.stringify(before.daily_readings) !== JSON.stringify(s.daily_readings)) fails.push('preserve_last_good');
    }
    test.steps.push({ fixture_id: id, description: f.fx.description_ko, expected: exp, actual, pass: fails.length === 0, fails, retry: !!isRetry });
  }

  async function runScenario(name, opts) {
    const sc = SCENARIOS[name];
    if (!sc) throw new Error(`알 수 없는 시나리오: ${name}`);
    await loadFixtures();
    const delay = opts && typeof opts.delayMs === 'number' ? opts.delayMs : STEP_DELAY_MS;
    const token = ++runToken;
    test = freshTest();
    test.scenario = name;
    test.running = true;
    renderTest();
    for (const id of sc.steps) {
      await sleep(delay);
      if (token !== runToken) return getTestState();
      applyStep(id, false);
      renderTest();
    }
    test.running = false;
    test.awaitingRetry = !!sc.retryWith;
    renderTest();
    return getTestState();
  }

  async function retry(opts) {
    const sc = test.scenario && SCENARIOS[test.scenario];
    if (!sc || !sc.failure || test.running) return getTestState();
    if (!test.state.status || test.state.status.freshness !== 'stale') return getTestState();
    const delay = opts && typeof opts.delayMs === 'number' ? opts.delayMs : STEP_DELAY_MS;
    const token = ++runToken;
    const id = sc.retryWith && test.awaitingRetry ? sc.retryWith : sc.failure;
    test.running = true;
    renderTest();
    await sleep(delay);
    if (token !== runToken) return getTestState();
    applyStep(id, true);
    test.running = false;
    if (sc.retryWith) { test.awaitingRetry = false; test.recovered = true; }
    renderTest();
    const st = $('test-status');
    if (st) st.focus({ preventScroll: true });
    return getTestState();
  }

  function reset() {
    runToken++;
    test = freshTest();
    renderTest();
    return getTestState();
  }

  function getTestState() {
    return JSON.parse(JSON.stringify({
      scenario: test.scenario, running: test.running, awaitingRetry: test.awaitingRetry,
      state: test.state, steps: test.steps
    }));
  }

  function statusText(s) {
    return s.status ? `${s.status.freshness} / ${s.status.error_code}` : '상태 없음 (초기화됨)';
  }

  function renderTest() {
    const s = test.state;
    const sc = test.scenario && SCENARIOS[test.scenario];

    // 시나리오 버튼 선택 표시
    document.querySelectorAll('#scenario-buttons .seg-btn').forEach((b) => {
      b.setAttribute('aria-pressed', String(b.dataset.scenario === test.scenario));
    });

    // 상태 줄 + 자동화용 속성
    const statusEl = $('test-status');
    statusEl.dataset.freshness = s.status ? s.status.freshness : 'empty';
    statusEl.dataset.errorCode = s.status ? s.status.error_code : 'empty';
    statusEl.dataset.rowCount = String(s.daily_readings.length);
    statusEl.setAttribute('tabindex', '-1');
    statusEl.replaceChildren(...[
      el('span', { class: 'muted', text: '상태' }),
      el('code', { 'data-testid': 'status-text', text: statusText(s) }),
      el('span', { class: 'muted', text: `· 행 ${s.daily_readings.length}개` }),
      test.running ? el('span', { class: 'muted', text: '· 실행 중…' }) : null
    ].filter(Boolean));
    if (s.status) setBadge('test-badge', s.status); else $('test-badge').hidden = true;

    // 실패 안내 + 다시 시도
    if (s.status && s.status.freshness === 'stale' && sc && sc.failure) {
      const isRecovery = !!sc.retryWith && test.awaitingRetry;
      const btn = el('button', {
        type: 'button', class: isRecovery ? 'primary-btn primary-btn-lg' : 'primary-btn', id: 'test-retry',
        disabled: test.running, onclick: () => retry()
      }, '다시 시도');
      const hint = isRecovery
        ? el('span', { class: 'small', text: '다시 시도하면 회복 fixture(T04-RECOVER-D2)를 재생합니다.' })
        : el('span', { class: 'small', text: '같은 실패 fixture를 다시 재생해 같은 오류가 나는지 확인합니다.' });
      const box = errorBox(s.status, s.last_run, btn);
      box.insertBefore(hint, box.lastChild);
      mount('test-error-box', box);
    } else if (test.recovered && s.status && s.status.freshness === 'fresh') {
      mount('test-error-box', el('div', { class: 'alert alert-info', role: 'status', text: '다시 시도에 성공해 최신 상태로 돌아왔습니다.' }));
    } else {
      mount('test-error-box');
    }

    // 현재 값
    if (s.current_reading) mount('test-reading', ...readingCard(s.current_reading, s.status, { live: false }));
    else mount('test-reading', el('div', { class: 'empty' }, [
      el('strong', { text: '시험 전입니다' }),
      el('span', { class: 'small', text: '위에서 시나리오를 고르세요.' })
    ]));

    // 단계 목록 (예정 단계 포함)
    const planned = sc ? sc.steps.slice() : [];
    const items = [];
    const done = test.steps;
    const maxLen = Math.max(planned.length, done.length);
    for (let i = 0; i < maxLen; i++) {
      const step = done[i];
      const id = step ? step.fixture_id : planned[i];
      const f = fixtures[id];
      items.push(el('li', { class: (step ? '' : 'is-pending') + (step && step.retry ? ' is-retry' : '') }, [
        el('span', { class: 'step-id', text: id + (step && step.retry ? ' (다시 시도)' : '') }),
        el('span', { class: 'step-desc', text: f ? f.fx.description_ko : '' }),
        el('span', { class: 'step-result' }, step
          ? [`${step.actual.freshness} / ${step.actual.error_code} · 행 ${step.actual.row_count}개 · 값 ${step.actual.stored_value} `,
            el('span', { class: 'tag ' + (step.pass ? 'tag-ok' : 'tag-bad'), text: step.pass ? '통과' : '불일치' })]
          : '대기')
      ]));
    }
    if (sc && sc.retryWith && test.awaitingRetry) {
      items.push(el('li', { class: 'is-pending' }, [
        el('span', { class: 'step-id', text: sc.retryWith }),
        el('span', { class: 'step-desc', text: '다시 시도 버튼을 누르면 실행됩니다.' }),
        el('span', { class: 'step-result', text: '대기' })
      ]));
    }
    if (!items.length) mount('test-steps', el('li', { class: 'is-pending' }, [el('span', { class: 'step-id', text: '단계 없음' }), el('span', { class: 'step-desc', text: '시나리오를 고르면 단계가 표시됩니다.' })]));
    else mount('test-steps', ...items);

    // 합성 일별 기록
    const cmp = s.last_comparison;
    const deltaText = cmp && cmp.state === 'comparable'
      ? `전일 대비 ${fmtSigned(cmp.signed, 0, 4)} ${cmp.unit} (${cmp.previous_record_date} → ${s.current_reading.record_date})`
      : '전일 대비: 비교할 이전 날짜 기록 없음';
    if (!s.daily_readings.length) {
      mount('test-rows', el('p', { class: 'muted', text: '저장된 합성 행이 없습니다.' }));
    } else {
      mount('test-rows',
        el('p', { class: 'small', text: `행 ${s.daily_readings.length}개 · ${deltaText}` }),
        table('같은 날짜는 한 행만 갱신, 다음 날짜는 새 행', ['기록 날짜', ['값', 'num'], '단위', 'record_id', ['갱신 횟수', 'num']],
          s.daily_readings.map((r) => el('tr', null, [
            td(r.record_date), td(fmtValue(r.normalized_value), 'num'), td(r.unit), td(el('code', { text: r.record_id })), td(String(r.update_count), 'num')
          ]))));
    }

    // 기대값 대조
    const sum = (o) => `${o.freshness} / ${o.error_code} · 행 ${o.row_count} · 값 ${o.stored_value} · 변화 ${o.delta == null ? '없음' : o.delta}`;
    if (!done.length) {
      mount('test-check', el('p', { class: 'muted', text: '실행한 단계가 없습니다.' }));
    } else {
      const passed = done.filter((x) => x.pass).length;
      mount('test-check',
        el('p', { class: 'small', text: `${done.length}단계 중 ${passed}단계 통과` }),
        table(null, ['fixture_id', '기대', '실제', '결과'], done.map((x) => el('tr', null, [
          td(el('code', { text: x.fixture_id })),
          td(sum(x.expected)),
          td(sum(x.actual)),
          td(el('span', { class: 'tag ' + (x.pass ? 'tag-ok' : 'tag-bad'), title: x.fails.join(', ') || null, text: x.pass ? '통과' : '불일치' }))
        ]))));
    }

    document.querySelectorAll('#scenario-buttons .seg-btn, #test-reset').forEach((b) => { b.disabled = false; });
  }

  /* =========================================================
   * 탭 + 해시 라우팅
   * ========================================================= */
  const tabs = [...document.querySelectorAll('[role="tab"]')];

  function selectTab(name, focus) {
    const target = tabs.find((t) => t.dataset.hash === name) || tabs[0];
    for (const t of tabs) {
      const on = t === target;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      $(t.getAttribute('aria-controls')).hidden = !on;
    }
    if (focus) target.focus();
    if (target.dataset.hash === 'test') loadFixtures().catch(() => {});
  }

  function fromHash() {
    const h = location.hash.replace('#', '');
    selectTab(h === 'test' ? 'test' : 'live', false);
  }

  tabs.forEach((t, i) => {
    t.addEventListener('click', () => {
      if (location.hash !== '#' + t.dataset.hash) history.replaceState(null, '', '#' + t.dataset.hash);
      selectTab(t.dataset.hash, false);
    });
    t.addEventListener('keydown', (e) => {
      let j = null;
      if (e.key === 'ArrowRight') j = (i + 1) % tabs.length;
      else if (e.key === 'ArrowLeft') j = (i - 1 + tabs.length) % tabs.length;
      else if (e.key === 'Home') j = 0;
      else if (e.key === 'End') j = tabs.length - 1;
      if (j === null) return;
      e.preventDefault();
      history.replaceState(null, '', '#' + tabs[j].dataset.hash);
      selectTab(tabs[j].dataset.hash, true);
    });
  });
  window.addEventListener('hashchange', fromHash);

  /* ---------- 이벤트 연결 ---------- */
  $('live-reload').addEventListener('click', loadLive);
  document.querySelectorAll('#scenario-buttons .seg-btn').forEach((b) => {
    b.addEventListener('click', () => { runScenario(b.dataset.scenario).catch(() => {}); });
  });
  $('test-reset').addEventListener('click', reset);

  // 자동화용 공개 API
  window.T04App = { runScenario, retry, reset, getTestState };

  fromHash();
  renderTest();
  loadLive();
})();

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
    box.replaceChildren(...nodes.flat().filter(Boolean));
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

  // 정수는 소수점 없이, 정수가 아니면 소수 둘째 자리까지
  function fmtValue(v) {
    if (typeof v !== 'number' || !Number.isFinite(v)) return String(v);
    return v.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: Number.isInteger(v) ? 0 : 2 });
  }
  // 부호 표시: 플러스 '+', 마이너스 '−'
  function fmtSigned(v) {
    if (v === 0) return '0';
    return (v > 0 ? '+' : '−') + fmtValue(Math.abs(v));
  }
  // 앱 자체 반올림 (core와 독립적으로 다시 계산하기 위함)
  const round4 = (v) => Math.round(v * 10000) / 10000;

  function tag(kind, text, title) {
    return el('span', { class: 'tag is-' + kind, title: title || null, text });
  }
  function badgeFor(status) {
    if (!status) return { cls: 'badge is-neutral', text: '기록 없음' };
    if (status.freshness === 'fresh') return { cls: 'badge is-ok', text: '최신' };
    return { cls: 'badge is-warn', text: '오래된 값' };
  }
  function setBadge(id, status) {
    const b = $(id);
    const info = badgeFor(status);
    b.className = info.cls;
    b.textContent = info.text;
    b.hidden = false;
  }

  function table(caption, headers, rows) {
    return el('div', { class: 'table-wrap', tabindex: '0', role: 'region', 'aria-label': caption || headers.map((h) => (Array.isArray(h) ? h[0] : h)).join(', ') }, [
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
  function kv(pairs, cls) {
    return el('dl', { class: 'kv' + (cls ? ' ' + cls : '') }, pairs.map(([k, v]) => el('div', null, [el('dt', { text: k }), el('dd', null, v)])));
  }
  function extLink(url, text) {
    try {
      const u = new URL(url);
      if (u.protocol !== 'https:') return text || url;
      return el('a', { href: u.href, target: '_blank', rel: 'noopener noreferrer', text: text || u.href });
    } catch (_) {
      return text || String(url);
    }
  }

  /* 값의 출처와 시각 (실제·합성 공용) */
  function readingCard(reading, status, opts) {
    const unit = reading.unit;
    const srcTime = reading.source_time
      ? [fmtKst(reading.source_time), opts.live ? el('span', { class: 'small', text: '(CISA 카탈로그 발행 시각)' }) : null]
      : el('span', { class: 'muted', text: '원천 시각 없음' });
    const src = [el('span', { text: reading.source_name }), el('span', { class: 'small' }, extLink(reading.source_url))];
    const pairs = [
      ['값', el('span', { class: 'big', text: fmtValue(reading.normalized_value) })],
      ['단위', unit],
      ['출처', src],
      ['출처 시각', srcTime],
      ['조회 시각', fmtKst(reading.fetched_at)],
      ['기준 시간대', 'Asia/Seoul (KST, UTC+9)'],
      ['기록 날짜', reading.record_date]
    ];
    if (opts.catalogVersion) pairs.push(['카탈로그 버전', el('code', { text: opts.catalogVersion })]);
    pairs.push(['상태', status
      ? [el('code', { text: `${status.freshness} / ${status.error_code}` }), tag(status.freshness === 'fresh' ? 'ok' : 'warn', status.freshness === 'fresh' ? '정상' : '오래된 값')]
      : '없음']);
    const out = [];
    if (opts.hero) {
      out.push(el('div', { class: 'hero-value' + (status && status.freshness === 'stale' ? ' is-stale' : '') }, [
        el('span', { class: 'hero-num', text: fmtValue(reading.normalized_value) }),
        el('span', { class: 'hero-unit', text: unit })
      ]));
    }
    out.push(kv(pairs));
    return out;
  }

  function errorBox(status, run, retryButton) {
    if (!status || status.freshness !== 'stale') return null;
    const info = ERROR_INFO[status.error_code] || { label: status.error_code, next: () => '' };
    return el('div', { class: 'alert alert-warn', role: 'status' }, [
      el('strong', { text: `실패 유형: ${info.label}` }),
      el('span', { text: `다음 행동: ${info.next(run)}` }),
      el('span', { class: 'small', text: '저장된 값은 마지막 정상값 그대로입니다.' }),
      retryButton ? el('div', { class: 'actions' }, retryButton) : null
    ]);
  }

  /* ---------- 상단 상태 바 ---------- */
  function tickClock() {
    const c = $('clock');
    const now = new Date();
    c.textContent = fmtKst(now.toISOString());
    c.setAttribute('datetime', now.toISOString());
  }
  function setHeader(st) {
    const pill = $('hdr-status');
    let cls = 'pill pill-none', text = '첫 수집 전';
    if (st && st.status && st.status.freshness === 'fresh') { cls = 'pill pill-ok'; text = '정상 수집'; }
    else if (st && st.status) { cls = 'pill pill-warn'; text = '오래된 값'; }
    else if (st === null) { text = '불러오기 실패'; }
    pill.className = cls;
    pill.querySelector('.pill-text').textContent = text;
    $('hdr-last').textContent = st && st.last_live_attempt_at ? fmtKst(st.last_live_attempt_at) : '—';
  }

  /* =========================================================
   * 탭 1: 실시간 관제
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
    setHeader(null);
    $('live-badge').hidden = true;
    mount('live-banner');
    renderKpis(null, null);
    const msg = () => el('p', { class: 'muted', text: '데이터를 불러오지 못했습니다.' });
    ['live-reading', 'live-compare', 'live-recent', 'live-vendors', 'live-attempt', 'live-note', 'live-rows', 'live-raw'].forEach((id) => mount(id, msg()));
    $('live-recent-meta').textContent = '';
  }

  /* KPI 타일 */
  function kpiTile(o) {
    return el('article', { class: 'kpi' + (o.primary ? ' kpi-primary' : '') + (o.stale ? ' is-stale' : '') }, [
      el('h2', { class: 'kpi-label', text: o.label }),
      el('p', { class: 'kpi-value' }, [
        el('span', { class: 'kpi-num' + (o.numCls ? ' ' + o.numCls : ''), text: o.value }),
        o.unit ? el('span', { class: 'kpi-unit', text: o.unit }) : null,
        o.dir ? el('span', { class: 'kpi-dir muted', text: o.dir }) : null
      ]),
      el('p', { class: 'kpi-cap', text: o.cap })
    ]);
  }

  function renderKpis(st, ind) {
    const cur = st && st.current_reading;
    const stale = !!(st && st.status && st.status.freshness === 'stale');
    const E = '—';
    const cnt = (v) => (typeof v === 'number' ? fmtValue(v) : E);
    const tiles = [];
    tiles.push(kpiTile({
      primary: true, stale, label: 'KEV 총 등재',
      value: cur ? fmtValue(cur.normalized_value) : E, unit: cur ? cur.unit : null, numCls: cur ? null : 'kpi-empty',
      cap: cur ? `실제 악용이 확인된 취약점 전체 수 (${cur.record_date} 기록)` : '첫 수집 후 표시됩니다.'
    }));
    const c = st && st.last_comparison;
    if (cur && c && c.state === 'comparable') {
      const word = c.direction === 'increase' ? '증가' : c.direction === 'decrease' ? '감소' : null;
      tiles.push(kpiTile({
        label: '전일 대비', value: word ? fmtSigned(c.signed) : '변동 없음', unit: word ? c.unit : null,
        dir: word, numCls: c.direction === 'increase' ? 'kpi-up' : null,
        cap: `${c.previous_record_date} 저장값과 비교`
      }));
    } else {
      tiles.push(kpiTile({ label: '전일 대비', value: E, numCls: 'kpi-empty', cap: '둘째 날 수집 후 표시' }));
    }
    tiles.push(kpiTile({
      label: '랜섬웨어 악용 확인', value: cnt(ind && ind.ransomware_known), unit: ind ? '건' : null,
      numCls: ind ? 'kpi-crit' : 'kpi-empty', cap: '랜섬웨어 공격에 쓰인 것이 확인된 수'
    }));
    tiles.push(kpiTile({
      label: '7일 내 조치 기한', value: cnt(ind && ind.due_within_7d), unit: ind ? '건' : null,
      numCls: ind ? null : 'kpi-empty', cap: '미국 연방기관 패치 마감일 기준'
    }));
    mount('live-kpis', ...tiles);
  }

  function renderLive(st) {
    const rows = [...st.daily_readings].sort((a, b) => a.record_date.localeCompare(b.record_date));
    const cur = st.current_reading;
    const curRow = cur ? rows.find((r) => r.record_date === cur.record_date) : null;
    const ind = cur ? (st.current_indicators || (curRow && curRow.indicators) || null) : null;
    const stale = !!(st.status && st.status.freshness === 'stale');

    setHeader(st);

    // 배너
    if (!cur) {
      mount('live-banner', el('div', { class: 'alert alert-empty', role: 'status' }, [
        el('strong', { text: '아직 첫 수집 전입니다.' }),
        el('span', { class: 'muted', text: 'GitHub Actions가 하루 한 번 KEV를 가져오면 표시됩니다.' })
      ]));
    } else if (stale) {
      const info = ERROR_INFO[st.status.error_code] || { label: st.status.error_code };
      mount('live-banner', el('div', { class: 'alert alert-warn', role: 'status' }, [
        el('strong', { text: `수집 실패: ${info.label}` }),
        el('span', { text: '마지막 정상값을 표시합니다. 아래 "마지막 수집 시도"에서 다음 행동을 확인하세요.' })
      ]));
    } else {
      mount('live-banner');
    }

    // 1. KPI
    renderKpis(st, ind);

    // 2. 출처와 시각
    if (!cur) {
      $('live-badge').hidden = true;
      mount('live-reading', el('div', { class: 'empty' }, [
        el('strong', { text: '표시할 값이 없습니다' }),
        el('span', { class: 'small', text: '첫 수집 뒤 값, 출처, 시각이 여기에 표시됩니다.' })
      ]));
    } else {
      setBadge('live-badge', st.status);
      mount('live-reading', readingCard(cur, st.status, { live: true, catalogVersion: ind && ind.catalog_version }));
    }

    // 3. 최근 등재
    renderRecent(ind, cur);
    // 4. 벤더
    renderVendors(ind);
    // 5. 전일 대비
    renderLiveCompare(st, rows);
    // 8. 마지막 수집 시도
    renderLiveAttempt(st);

    // 9. 플랫폼 기록용
    mount('live-note', cur ? el('dl', { class: 'kv kv-compact' }, [
      ['source_url', el('code', { text: cur.source_url })],
      ['source_time', el('code', { text: cur.source_time || 'null' })],
      ['normalized_value', el('code', { text: String(cur.normalized_value) })],
      ['unit', el('code', { text: cur.unit })]
    ].map(([k, v]) => el('div', null, [el('dt', { text: k }), el('dd', null, v)])))
      : el('p', { class: 'muted', text: '첫 수집 뒤 표시됩니다.' }));

    // 6. 일별 기록
    if (!rows.length) {
      mount('live-rows', el('p', { class: 'muted', text: '아직 저장된 행이 없습니다.' }));
    } else {
      const demo = dummyDayTwo(rows);
      const demoRows = demo ? [el('tr', { class: 'is-dummy-row' }, [
        td(el('span', { class: 'cell-stack' }, [demo.fake.record_date, el('span', null, tag('warn', '더미'))])),
        td(fmtValue(demo.fake.normalized_value), 'num'), td('—', 'num'), td('더미 예시', 'time'), td('—', 'time'), td('—', 'time'), td('—', 'num'),
        td(el('span', { class: 'small', text: '저장되지 않음' }))
      ])] : [];
      mount('live-rows', table('같은 날짜는 한 행만 갱신, 다음 날짜는 새 행. "더미" 행은 실제 기록이 아닌 예시', [
        '기록 날짜', ['총 등재(건)', 'num'], ['랜섬웨어', 'num'], '출처 시각', '처음 조회', '마지막 조회', ['갱신 횟수', 'num'], 'record_id'
      ], demoRows.concat(rows.slice().reverse().map((r) => el('tr', null, [
        td(r.record_date),
        td(fmtValue(r.normalized_value), 'num'),
        td(r.indicators && typeof r.indicators.ransomware_known === 'number' ? fmtValue(r.indicators.ransomware_known) : '—', 'num'),
        td(r.reading && r.reading.source_time ? fmtKst(r.reading.source_time) : '없음', 'time'),
        td(fmtKst(r.first_fetched_at), 'time'),
        td(fmtKst(r.last_fetched_at), 'time'),
        td(String(r.update_count), 'num'),
        td(el('code', { text: r.record_id }))
      ])))));
    }

    // 7. 원본 대조
    renderLiveRaw(rows);
  }

  function renderRecent(ind, cur) {
    const meta = $('live-recent-meta');
    if (!ind || !Array.isArray(ind.recent) || !ind.recent.length) {
      meta.textContent = '';
      mount('live-recent', el('p', { class: 'muted', text: cur ? '저장된 최근 등재 목록이 없습니다.' : '첫 수집 뒤 최근 등재 10건이 표시됩니다.' }));
      return;
    }
    const from = Core.addDays(cur.record_date, -6);
    meta.textContent = typeof ind.added_last_7d === 'number' ? `최근 7일 신규 ${fmtValue(ind.added_last_7d)}건 · 최신 10건 표시` : '최신 10건 표시';
    const trs = ind.recent.map((x) => {
      const isNew = typeof x.dateAdded === 'string' && x.dateAdded >= from && x.dateAdded <= cur.record_date;
      const cveOk = typeof x.cveID === 'string' && /^CVE-\d{4}-\d{4,}$/.test(x.cveID);
      const ransom = x.knownRansomwareCampaignUse === 'Known';
      return el('tr', { class: isNew ? 'is-fresh-row' : null }, [
        td(el('span', { class: 'cell-stack' }, [x.dateAdded || '—', isNew ? el('span', null, tag('new', '신규')) : null])),
        td(cveOk ? el('a', { class: 'cve', href: `https://nvd.nist.gov/vuln/detail/${x.cveID}`, target: '_blank', rel: 'noopener noreferrer', text: x.cveID }) : el('span', { class: 'cve', text: String(x.cveID) })),
        td(el('span', { class: 'cell-stack' }, [el('span', { text: x.vendorProject || '—' }), el('span', { class: 'small', text: x.product || '' })])),
        td(x.vulnerabilityName || '—', 'wrap'),
        td(x.dueDate || '—'),
        td(ransom ? tag('crit', '확인됨') : tag('neutral', '미확인'))
      ]);
    });
    mount('live-recent', table('새로 등재된 순서. 왼쪽 파란 선과 "신규"는 기록 날짜 기준 최근 7일 등재', [
      '등재일', 'CVE', '벤더 · 제품', '취약점 이름', '조치 기한', '랜섬웨어'
    ], trs));
  }

  function renderVendors(ind) {
    const list = ind && Array.isArray(ind.top_vendors) ? ind.top_vendors : [];
    if (!list.length) {
      mount('live-vendors', el('p', { class: 'muted', text: '첫 수집 뒤 표시됩니다.' }));
      return;
    }
    const max = Math.max(...list.map((v) => v.count), 1);
    mount('live-vendors', el('ol', { class: 'bars', 'aria-label': '벤더별 등재 건수' }, list.map((v) => {
      const fill = el('span', { class: 'bar-fill' });
      fill.style.width = `${Math.max(2, Math.round((v.count / max) * 100))}%`; // CSSOM: CSP 허용
      return el('li', { class: 'bar-row' }, [
        el('span', { class: 'bar-name', title: v.vendor, text: v.vendor }),
        el('span', { class: 'bar-track', 'aria-hidden': 'true' }, fill),
        el('span', { class: 'bar-count', text: `${fmtValue(v.count)}건` })
      ]);
    })));
  }


  /* 더미 예시: 실제 기록이 1건뿐일 때만, 둘째 날 계산 방식을 보여 주는 표시용 값.
     저장 파일에는 쓰지 않고 실제 기록과 구분해 '더미'로 표시합니다. */
  const DUMMY_DELTA = 3;
  function dummyDayTwo(rows) {
    if (rows.length !== 1) return null;
    const real = rows[0];
    const fake = {
      signal_id: real.signal_id, record_date: Core.addDays(real.record_date, 1),
      normalized_value: real.normalized_value + DUMMY_DELTA, unit: real.unit
    };
    const c = Core.comparisonFor([real, fake], fake);
    const panel = el('div', { class: 'alert alert-warn', role: 'note' }, [
      el('strong', { text: '더미 예시 (실제 기록 아님)' }),
      el('span', { text: `둘째 날 값을 가정한 계산 예시입니다: ${fmtValue(fake.normalized_value)} (${fake.record_date}, 더미) − ${fmtValue(real.normalized_value)} (${real.record_date}, 실제) = ${fmtSigned(c.signed)}${c.unit}` }),
      el('span', { class: 'small', text: '실제 둘째 날 기록이 저장되면 이 예시는 자동으로 사라집니다.' })
    ]);
    return { fake, panel };
  }

  function renderLiveCompare(st, rows) {
    const c = st.last_comparison;
    const out = [];
    if (c && c.state === 'comparable' && st.current_reading) {
      const word = c.direction === 'increase' ? '증가' : c.direction === 'decrease' ? '감소' : null;
      out.push(el('p', { class: 'delta' + (c.direction === 'increase' ? ' delta-up' : c.direction === 'decrease' ? ' delta-down' : '') },
        word ? `${fmtSigned(c.signed)}${c.unit} (${word})` : '변동 없음'));
      const curRow = rows.find((r) => r.record_date === st.current_reading.record_date) || rows[rows.length - 1];
      out.push(el('p', { class: 'formula' }, [
        '오늘 저장값 − 이전 날짜 저장값 = ', el('br'),
        el('b', { text: `${fmtValue(curRow.normalized_value)} (${curRow.record_date}) − ${fmtValue(c.previous_value)} (${c.previous_record_date}) = ${fmtSigned(c.signed)}${c.unit}` })
      ]));
    } else if (c && c.state === 'unit_mismatch') {
      out.push(el('p', { class: 'muted', text: '이전 기록과 단위가 달라 비교하지 않습니다.' }));
    } else {
      out.push(el('p', { class: 'muted', text: '비교할 이전 날짜 기록이 아직 없습니다. 둘째 날 수집 후 표시됩니다.' }));
    }

    // 저장값으로 독립 재계산
    if (rows.length >= 2) {
      const last = rows[rows.length - 1];
      const prev = rows[rows.length - 2];
      const mine = round4(last.normalized_value - prev.normalized_value);
      const theirs = c && c.state === 'comparable' ? c.signed : null;
      const ok = theirs !== null && mine === theirs;
      out.push(el('p', { class: 'check-line' }, [
        `저장값으로 다시 계산: ${fmtValue(last.normalized_value)} − ${fmtValue(prev.normalized_value)} = ${fmtSigned(mine)}`,
        tag(ok ? 'ok' : 'crit', ok ? '일치' : '불일치')
      ]));
    } else {
      out.push(el('p', { class: 'small', text: '저장값으로 다시 계산: 저장된 날짜가 둘 이상일 때 표시' }));
    }
    out.push(el('p', { class: 'note', text: 'KEV는 항목이 거의 지워지지 않습니다. 그래서 증가분 ≈ 새로 악용이 확인된 취약점 수입니다.' }));
    const demo = dummyDayTwo(rows);
    if (demo) out.push(demo.panel);
    mount('live-compare', ...out);
  }

  function renderLiveAttempt(st) {
    const run = st.last_run;
    const outcome = !run ? el('span', { class: 'muted', text: '기록 없음' }) : run.outcome === 'success' ? tag('ok', '성공') : tag('warn', '실패');
    const pairs = [
      ['시도 시각', fmtKst(st.last_live_attempt_at)],
      ['결과', outcome],
      ['상태', st.status ? el('code', { text: `${st.status.freshness} / ${st.status.error_code}` }) : '없음']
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
        if (!res.ok) return { row: r, error: `원본 없음 (HTTP ${res.status})`, url };
        return { row: r, raw: await res.json(), url };
      } catch (e) {
        return { row: r, error: '원본을 불러오지 못함', url };
      }
    }));

    const trs = results.slice().reverse().map(({ row, raw, error }) => {
      const shown = fmtValue(row.normalized_value);
      if (error) {
        return el('tr', null, [td(row.record_date), td(el('span', { class: 'muted', text: error }), 'num'),
          td(String(row.normalized_value), 'num'), td(shown, 'num'), td(tag('crit', '원본 없음'))]);
      }
      const body = raw && raw.body;
      const count = body && typeof body.count === 'number' ? body.count : undefined;
      const rawOk = count === row.normalized_value;
      const shownOk = Number(shown.replace(/,/g, '')) === Math.round(row.normalized_value * 100) / 100;
      const ok = rawOk && shownOk;
      return el('tr', null, [
        td(row.record_date),
        td(count === undefined ? '없음' : String(count), 'num'),
        td(String(row.normalized_value), 'num'),
        td(shown, 'num'),
        td(tag(ok ? 'ok' : 'crit', ok ? '일치' : '불일치'))
      ]);
    });

    const details = results.slice().reverse().map(({ row, raw, url, error }) => {
      const body = raw && raw.body;
      const content = error
        ? [el('p', { class: 'muted', text: error })]
        : [kv([
          ['title', body && body.title != null ? String(body.title) : '없음'],
          ['catalogVersion', body && body.catalogVersion != null ? el('code', { text: String(body.catalogVersion) }) : '없음'],
          ['dateReleased', body && body.dateReleased ? [el('code', { text: String(body.dateReleased) }), el('span', { class: 'small', text: fmtKst(body.dateReleased) })] : '없음'],
          ['count', body && body.count != null ? el('code', { text: String(body.count) }) : '없음'],
          ['vulnerabilities 개수', body && Array.isArray(body.vulnerabilities) ? `${fmtValue(body.vulnerabilities.length)}개` : '없음'],
          ['fetched_at', raw.fetched_at ? fmtKst(raw.fetched_at) : '없음'],
          ['http_status', raw.http_status != null ? String(raw.http_status) : '없음']
        ], 'kv-compact')];
      if (url) content.push(el('p', { class: 'small' }, ['전체 원본: ', el('a', { href: url, target: '_blank', rel: 'noopener', text: url.replace(/^\.\//, '') }), ' (약 2MB)']));
      return el('details', null, [
        el('summary', { text: `원본 요약 · ${row.record_date}` }),
        el('div', { class: 'details-body' }, content)
      ]);
    });

    mount('live-raw',
      table('화면 표시값은 저장값을 천 단위 쉼표로 표시한 값', [
        '기록 날짜', ['원본 count', 'num'], ['저장값 normalized_value', 'num'], ['화면 표시값', 'num'], '일치 여부'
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
        type: 'button', class: isRecovery ? 'btn-primary btn-lg' : 'btn-primary', id: 'test-retry',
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
    if (s.current_reading) mount('test-reading', ...readingCard(s.current_reading, s.status, { live: false, hero: true }));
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
            el('span', { class: 'tag ' + (step.pass ? 'is-ok' : 'is-crit'), text: step.pass ? '통과' : '불일치' })]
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
      ? `전일 대비 ${fmtSigned(cmp.signed)} ${cmp.unit} (${cmp.previous_record_date} → ${s.current_reading.record_date})`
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
          td(el('span', { class: 'tag ' + (x.pass ? 'is-ok' : 'is-crit'), title: x.fails.join(', ') || null, text: x.pass ? '통과' : '불일치' }))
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

  tickClock();
  setInterval(tickClock, 1000);
  fromHash();
  renderTest();
  loadLive();
})();

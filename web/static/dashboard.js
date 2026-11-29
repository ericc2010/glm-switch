/* The GLM cluster page: reads /api/status every 2 s and /api/history every 10 s, drives the Dyno gauges and cards,
 * and sends the switch, drop, restart and diagnostics actions to the same server. */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const THEMES = ['carbon-lime', 'carbon-orange', 'midnight-ice', 'ivory-crimson'];
  const NAMES = { normal: 'Normal', ablit: 'Ablit', none: 'No model', unknown: 'Unknown' };
  const STATE = { up: 'Up', starting: 'Starting', switching: 'Switching', down: 'Down', failed: 'Failed', unresponsive: 'Not answering' };
  const TONE = { up: 'success', starting: 'warning', switching: 'warning', down: 'danger', failed: 'danger', unresponsive: 'danger' };
  const TYPICAL = { restart: 140, switch: 210, deepseek: 420 };  // GLM: a restart 2–2.5 min, a switch 3–4 min; DeepSeek ~6–8 min warm
  const MODEL_NAMES = { glm: 'GLM-5.3-Flash', deepseek: 'DeepSeek V4 Flash' };
  const DOWNTIME = { glm: 'about 2–6 minutes', deepseek: 'about 5–10 minutes (longer, 15+, the first time after an update, while it compiles)' };
  // "DeepSeek V4 Flash · Ablit": the model and its weights; the model is left out when there is only one
  const label = (s, model, weights) => ((s.models || []).length > 1 && MODEL_NAMES[model] ? MODEL_NAMES[model] + ' · ' : '') + (NAMES[weights] || weights);
  const WARN = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8.5 3.2a1.7 1.7 0 0 1 3 0l6.1 10.9a1.7 1.7 0 0 1-1.5 2.5H3.9a1.7 1.7 0 0 1-1.5-2.5z"/><path d="M10 7v4.2"/><circle cx="10" cy="13.7" r=".65" fill="currentColor" stroke="none"/></svg>';
  // Ablit's mark: a skull and crossbones in the same stroke style as the other icons (currentColor, 20 px grid)
  const SKULL = '<svg class="skull" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
    + '<path d="M10 1.8c-3.5 0-5.9 2.4-5.9 5.4 0 1.8.8 3.1 2.1 3.9v1.5c0 .5.4.8.8.8h6c.4 0 .8-.3.8-.8v-1.5c1.3-.8 2.1-2.1 2.1-3.9 0-3-2.4-5.4-5.9-5.4z"/>'
    + '<circle cx="7.7" cy="7.6" r="1.35" fill="currentColor" stroke="none"/><circle cx="12.3" cy="7.6" r="1.35" fill="currentColor" stroke="none"/>'
    + '<path d="M10 9.4l-.75 1.35h1.5z" fill="currentColor" stroke="none"/><path d="M8.4 13.4v-1.3M10 13.4v-1.3M11.6 13.4v-1.3"/>'
    + '<path d="M3.2 15.2l13.6 3.4M16.8 15.2L3.2 18.6"/><circle cx="3" cy="15" r=".9"/><circle cx="17" cy="15" r=".9"/><circle cx="3" cy="18.8" r=".9"/><circle cx="17" cy="18.8" r=".9"/></svg>';
  const FILE = '<svg class="request-icon" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><path d="M4 1h7l5 5v13H4z"/><path d="M11 1v6h5"/></svg>';

  let S = null;            // the last status
  let busy = false, timer = null, typical = TYPICAL.switch;
  let clock = { started: null, offset: 0 };  // offset: server clock minus this browser's clock
  let toastTimer = null, detailOpener = null, settingsOpener = null;
  const detailDialog = $('detail-dialog'), settingsDialog = $('settings-dialog');
  const recoveryMenu = $('recovery-menu'), recoveryButton = $('recovery-button');

  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const valid = v => typeof v === 'number' && Number.isFinite(v) && v >= 0;
  const num = (v, d) => valid(v) ? v.toLocaleString('en-US', { minimumFractionDigits: d || 0, maximumFractionDigits: d || 0 }) : '—';
  const unit = (v, suffix, d) => valid(v) ? num(v, d) + '<small>' + esc(suffix) + '</small>' : '—';
  const mmss = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  function dur(s) {
    if (!valid(s)) return '—';
    const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), sec = Math.floor(s % 60);
    return h ? `${h} h ${m} min` : m ? `${m} min ${sec} s` : `${sec} s`;
  }
  const upfor = s => valid(s) ? `${Math.floor(s / 3600)}h ${Math.floor(s % 3600 / 60)}m` : '—';
  const WORDS = { 1: 'one', 2: 'two', 3: 'three', 4: 'four' };
  const nSparks = () => ((S && S.nodes) || []).length;
  const allSparks = () => { const n = nSparks(); return n ? `all ${WORDS[n] || n} Sparks` : 'every Spark'; };
  const theSparks = () => { const n = nSparks(); return n ? `the ${WORDS[n] || n} Sparks` : 'the Sparks'; };
  function compact(n) {  // 1,234 · 56 k · 73.9 M · 1.20 B, with the exact figure in the title
    if (!valid(n)) return '—';
    const f = n >= 1e9 ? [(n / 1e9).toFixed(2), 'B'] : n >= 1e6 ? [(n / 1e6).toFixed(1), 'M'] : n >= 1e4 ? [(n / 1e3).toFixed(0), 'k'] : [num(n), ''];
    return `<span title="${num(n)}">${f[0]}${f[1] ? '<span class="number-unit"> ' + f[1] + '</span>' : ''}</span>`;
  }

  // the two meters glide to each new reading over ~0.9 s instead of stepping
  const glide = {};
  function glideTo(id, v, apply) {
    if (v == null) { delete glide[id]; apply(null); return; }
    const g = glide[id] || (glide[id] = { cur: v });
    Object.assign(g, { from: g.cur, to: v, t0: performance.now(), apply, done: false });
  }
  setInterval(() => {
    const now = performance.now();
    for (const g of Object.values(glide)) {
      if (g.done) continue;
      const p = Math.min(1, (now - g.t0) / 900);
      g.cur = g.from + (g.to - g.from) * (1 - Math.pow(1 - p, 3));
      g.done = p >= 1;
      g.apply(g.cur);
    }
  }, 50);

  function notify(message, tone) {
    clearTimeout(toastTimer);
    $('toast').hidden = false;
    $('toast').className = 'toast' + (tone ? ' tone-' + tone : '');
    $('toast').textContent = message;
    toastTimer = setTimeout(() => { $('toast').hidden = true; }, 7000);
  }
  function said(msg) {  // the last action's result, under the model profiles
    $('action-note').hidden = false;
    $('action-note').textContent = new Date().toLocaleTimeString() + ' · ' + msg;
  }

  /* ---------- rendering ---------- */
  function tick() {
    if (!clock.started) return;
    const el = Math.max(0, Date.now() / 1000 + clock.offset - clock.started);
    $('clock').textContent = mmss(el);
    $('tfill').style.width = Math.min(100, 100 * el / typical) + '%';
    $('tbar').className = 'bar' + (el > typical * 1.4 ? ' warn-fill' : '');
  }
  setInterval(tick, 1000);

  function stepOf(log) {  // the switch's current step, from its log
    const l = log.trim().split('\n').reverse();
    const has = re => l.find(x => re.test(x));
    if (has(/going back to/)) return 'The new model did not start — going back to the previous one';
    if (has(/up after/)) return 'Model is up — sending a test question';
    if (has(/starting it/)) return `Loading the model on ${allSparks()}` + (has(/waiting\.\.\./) ? '' : '…');
    if (has(/stopping the cluster/)) return 'Stopping the current model';
    return 'Checking that everything is ready';
  }

  function renderHeader(s) {
    const restarting = s.switching && s.action === 'restart';
    const model = s.model && s.model !== 'none' ? label(s, s.model, s.serving) : NAMES[s.serving] || s.serving;
    const target = s.action === 'use' ? label(s, s.action_model, s.action_target || s.configured) : NAMES[s.configured] || s.configured;
    $('pill').textContent = restarting ? 'Restarting' : STATE[s.state] || s.state;
    $('pill').className = 'pill tone-' + (TONE[s.state] || 'muted');
    const nodes = s.nodes || [], online = nodes.filter(n => n.reachable).length;
    const tone = online === nodes.length && nodes.length ? 'success' : online ? 'warning' : 'danger';
    $('cluster-status').className = 'cluster-status status-tone-' + tone;
    $('cluster-status').querySelector('.status-text').textContent = `${online} / ${nodes.length || '—'} Sparks online`;
    if (nodes.length) $('brand-count').textContent = `${WORDS[nodes.length] || nodes.length} DGX Sparks`;
    if (s.model && MODEL_NAMES[s.model]) $('brand-model').textContent = MODEL_NAMES[s.model].replace('-Flash', '').replace(' Flash', '');
    const hero = {
      up: `<b>${model} model is answering</b> for ${dur(s.state_seconds)}`,
      starting: `<b>Loading the model on ${allSparks()}</b> for ${dur(s.state_seconds)} (usually 2–6 min)`,
      switching: restarting ? `<b>Restarting the ${model} model</b>` : `<b>Switching to ${target}</b>`,
      down: '<b>The model is stopped</b>',
      failed: `<b>The model failed to start</b> (see the last switch log, or journalctl -u ${s.unit || 'glm53'})`,
      unresponsive: `<b>The model process is running but its API is not answering</b> for ${dur(s.state_seconds)}: try Drop all, then Restart model`,
    }[s.state] || esc(s.state);
    $('hero').innerHTML = hero;
    $('source-strip').className = 'source-strip' + (TONE[s.state] === 'danger' ? ' is-bad' : TONE[s.state] === 'warning' ? ' is-alert' : '');
    const ls = s.last_switch;
    let right = '';
    if (ls && !s.switching) {
      const ago = Math.round((s.now - ls.finished) / 60);
      const was = label(s, ls.model, ls.serving);
      right = (ls.result === 'restarted' ? `last restart of ${was} took ${mmss(ls.seconds)}`
        : ls.result === 'done' ? `last switch to ${was} took ${mmss(ls.seconds)}`
        : `last switch failed, back on ${was} after ${mmss(ls.seconds)}`)
        + (ago < 1 ? ' · just now' : ago < 120 ? ` · ${ago} min ago` : '');
    }
    $('source-right').textContent = right.toUpperCase();
    document.body.className = 'data-' + s.state;
    document.title = `Dyno · ${restarting ? 'Restarting' : STATE[s.state] || s.state}` + (s.state === 'up' ? ` · ${model}` : '');

    // the switch timer strip
    if (s.switching && s.switch_started) {
      typical = (s.action === 'use' ? s.action_model : s.model) === 'deepseek' ? TYPICAL.deepseek : restarting ? TYPICAL.restart : TYPICAL.switch;
      clock = { started: s.switch_started, offset: s.now - Date.now() / 1000 };
      $('switch-strip').hidden = false;
      $('step').textContent = stepOf(s.log || '') + ` · usually ${mmss(typical - 30)}–${mmss(typical + 30)}`;
      tick();
    } else {
      clock.started = null;
      $('switch-strip').hidden = true;
    }
    $('error-strip').hidden = !s.error;
    $('error-text').textContent = s.error ? 'Status error: ' + s.error : '';
    $('updated').textContent = s.updated ? 'updated ' + new Date(s.updated * 1000).toLocaleTimeString() : '';
  }

  function gaugeThroughput(v, peak) {
    $('throughput-gauge').innerHTML = DynoGauges.throughput({ value: v, peak, label: 'INFERENCE', unit: 'TOKENS / S', id: 'cluster-throughput', unavailable: v == null });
  }
  function renderGauges(s) {
    const L = s.live, T = s.totals || {};
    const peak = valid(T.peak_tps) && T.peak_tps > 0 ? T.peak_tps : null;
    glideTo('tps', L ? L.tokens_per_s : null, v => gaugeThroughput(v, peak));
    $('dial-source').textContent = L ? 'live · reply tokens of all streams together' : 'no current data';
    $('dial-dot').style.background = L ? '' : 'var(--text-muted)';
    $('dial-range').textContent = '0–' + Math.ceil(Math.max(200, L ? L.tokens_per_s : 0, peak || 0) / 50) * 50;
    const gpus = (s.nodes || []).filter(n => n.reachable && n.gpu_pct != null && !isNaN(n.gpu_pct)).map(n => Number(n.gpu_pct));
    const mean = gpus.length ? gpus.reduce((a, b) => a + b, 0) / gpus.length : null;
    $('gpu-gauge').innerHTML = DynoGauges.percent({ value: mean == null ? null : Math.round(mean), label: 'AVG GPU', id: 'average-gpu', unavailable: mean == null });
    $('gpu-coverage').textContent = `${gpus.length} / ${(s.nodes || []).length}`;
    $('memory-gauge').innerHTML = DynoGauges.percent({ value: L ? L.pool_free_pct : null, label: 'FREE', id: 'memory-pool-free', unavailable: !L });
    $('requests-value').textContent = L ? (L.max_at_once == null ? `${L.requests_running}` : `${L.requests_running} / ${L.max_at_once}`) : '— / —';  // vLLM reports no maximum
    $('requests-caption').textContent = L && L.requests_waiting ? `${L.requests_waiting} more queued` : "of the engine's lanes";
    const G = L && L.progress;
    glideTo('cable', L ? L.cable_mb_s : null, v => {
      $('interconnect-value').innerHTML = v == null ? '—' : v >= 1000 ? (v / 1000).toFixed(1) + ' <span class="unit">GB/s</span>' : Math.round(v) + ' <span class="unit">MB/s</span>';
    });
    const cap = $('interconnect-caption');
    cap.className = 'metric-caption' + (G ? G.state === 'stalled' ? ' tone-danger' : G.state === 'loading' ? ' tone-warning' : G.state === 'decoding' ? ' tone-success' : '' : '');
    cap.textContent = !G ? 'on the ring cables' : G.state === 'loading' ? 'a prompt is loading' : G.state === 'decoding' ? 'answering' : G.state === 'stalled' ? `nothing moving for ${G.stalled_s} s` : 'quiet';
  }

  function nodeStatus(n) {
    if (!n.reachable) return { label: 'Offline', cls: 'status-failed' };
    const running = (n.model || '').startsWith('Up');
    if (running && n.cables_up === 2) return { label: 'Running', cls: '' };
    if (running) return { label: 'Check cables', cls: 'status-stale' };
    return { label: 'Model not running', cls: 'status-unknown' };
  }
  function renderNodes(s) {
    const nodes = s.nodes || [];
    $('node-count').textContent = `(${nodes.length})`;
    $('nodes-grid').innerHTML = nodes.length ? nodes.map((n, i) => {
      const st = nodeStatus(n);
      const rank = (n.role.match(/rank (\d+)/) || [])[1] ?? '—';
      const head = /head/.test(n.role);
      const gpu = n.reachable && n.gpu_pct != null ? Number(n.gpu_pct) : null;
      const low = n.reachable && n.mem_free_gib != null && n.mem_free_gib < 4;
      return `<button class="node-card" type="button" data-node-index="${i}" aria-label="Details for ${esc(n.name)}">
        <div class="node-topline"><span class="rank-badge" aria-hidden="true">${esc(rank)}</span><div class="node-name"><h3 title="${esc(n.name)}">${esc(n.name)}</h3><span class="node-role">${head ? 'Head · ' : ''}Rank ${esc(rank)}</span></div>
        <div class="node-state"><span class="node-status ${st.cls}"><span class="status-dot" aria-hidden="true"></span>${st.label}</span><span class="node-uptime">${n.reachable ? 'UP ' + upfor(n.uptime_s) : 'NOT REACHABLE'}</span></div></div>
        <div class="node-metrics"><div class="node-metric"><span class="node-metric-label">GPU</span><strong class="node-metric-value">${gpu == null ? '—' : num(gpu) + '%'}</strong><div class="gpu-track" aria-hidden="true">${gpu == null ? '' : `<span style="width:${gpu}%"></span>`}</div></div>
        <div class="node-metric"><span class="node-metric-label">Temp</span><strong class="node-metric-value">${n.reachable ? unit(Number(n.temp_c), '°C') : '—'}</strong></div>
        <div class="node-metric"><span class="node-metric-label">Clock</span><strong class="node-metric-value">${n.reachable ? unit(Number(n.clock_mhz), ' MHz') : '—'}</strong></div></div>
        <div class="node-bottom"><div><span class="node-metric-label">Free memory</span><strong class="node-metric-value${low ? ' tone-danger' : ''}" title="${low ? 'under 4 GiB: little headroom for big prompts' : ''}">${n.reachable ? unit(n.mem_free_gib, ' GiB', 1) : '—'}</strong></div>
        <div><span class="node-metric-label">Cables</span><strong class="node-metric-value cables-value${n.reachable && n.cables_up !== 2 ? ' tone-danger' : ''}">${n.reachable ? num(n.cables_up) + ' / 2' : '—'}<span class="detail-arrow" aria-hidden="true">↗</span></strong></div></div></button>`;
    }).join('') : '<div class="empty-nodes"><h3>No Spark readings yet</h3><p>The first reading takes a few seconds.</p></div>';
  }

  const RSTATE = { streaming: ['Streaming', 'success'], waiting: ['Waiting for reply', 'warning'], paused: ['Reply paused', 'warning'], gone: ['Client gone', 'warning'], idle: ['Idle', 'muted'] };
  function renderRequests(s) {
    const C = s.connections || [], R = s.recent_clients || [];
    const held = C.filter(c => c.state !== 'idle').length;
    $('request-count').textContent = C.length || R.length ? `(${held} active · ${C.length} connected${R.length ? ` · ${R.length} recent` : ''})` : '';
    // A client between two short requests has no open connection: list it for a while, without a Drop button.
    const recent = R.map(r => `<div class="request-card is-recent"><div class="request-summary">${FILE}<div class="request-identity"><strong class="request-name" title="${esc(r.client)}">${esc(r.client)}</strong><span class="request-subtitle">${esc(r.peer)}</span></div><span class="request-chip tone-muted"><span class="status-dot" aria-hidden="true"></span>Between requests</span></div>
        <dl class="request-metrics"><div><dt>Last seen</dt><dd>${dur(r.last_seen_s)} ago</dd></div><div><dt>Connection</dt><dd>closed</dd></div></dl></div>`).join('');
    $('request-list').innerHTML = C.length || R.length ? C.map(c => {
      let [label, tone] = RSTATE[c.state] || [c.state, 'muted'];
      if (c.note === 'loading') label += ' · prompt loading';
      else if (c.note === 'stalled') { label += ' · engine stalled'; tone = 'danger'; }
      else if (c.stuck) { label += ' · stuck?'; tone = 'danger'; }
      return `<div class="request-card${c.stuck ? ' is-stuck' : ''}"><div class="request-summary">${FILE}<div class="request-identity"><strong class="request-name" title="${esc(c.client)}">${esc(c.client)}</strong><span class="request-subtitle">${esc(c.peer)}</span></div><span class="request-chip tone-${tone}"><span class="status-dot" aria-hidden="true"></span>${esc(label)}</span></div>
        <dl class="request-metrics"><div><dt>Since request</dt><dd>${c.state === 'idle' ? '—' : dur(c.seconds)}</dd></div><div><dt>Sent to it</dt><dd>${num(c.bytes_sent)} B</dd></div>
        <div class="act"><button class="drop-button" type="button" data-peer="${esc(c.peer)}" ${s.switching ? 'disabled' : ''}>Drop</button></div></dl></div>`;
    }).join('') + recent : '<div class="request-empty"><strong>No clients connected</strong><p>Requests appear here the moment a client connects; each one can be dropped on its own. A client stays listed for ' + (s.recent_s || 30) + ' s after its last request.</p></div>';
    const U = s.unmatched_requests || 0;
    $('unmatched-strip').hidden = !U;
    $('unmatched-text').innerHTML = `<strong>${U} request(s) running with no connection listed for ${dur(s.unmatched_for_s)}</strong> — the client hung up, or it was sent from the head itself. Drop all cannot reach it; if it never ends, restart the model.`;
    const G = s.live && s.live.progress;
    const stuck = C.filter(c => c.stuck);
    $('stall-strip').hidden = !stuck.length && !(G && G.state === 'stalled');
    if (G && G.state === 'stalled') $('stall-text').innerHTML = `<strong>The engine has moved nothing over the cables for ${dur(G.stalled_s)}</strong> with ${G.filling + G.decoding} stream(s) held: a real hang, not a long prompt. Drop the waiting request(s); if the count stays, restart the model.`;
    else if (stuck.length) $('stall-text').innerHTML = stuck.map(c => `<strong>${esc(c.client)}</strong> has waited ${dur(c.seconds)} with no reply`).join(' · ') + " — if that's not a very long prompt, drop it.";
  }

  function renderModels(s) {
    const W = s.weights || {};
    $('models-caption').textContent = s.switching ? 'switch in progress' : s.state === 'up' ? 'live' : STATE[s.state] || '';
    const models = (s.models && s.models.length) ? s.models : [{ id: 'glm', name: MODEL_NAMES.glm, weights: W }];
    $('model-grid').innerHTML = models.flatMap(M => ['normal', 'ablit'].map(v => {
      const ready = (M.weights || {})[v] === 'ready', ablit = v === 'ablit';
      const serving = s.model === M.id && s.serving === v, active = serving && s.state === 'up';
      const name = label(s, M.id, v), canSwitch = ready && !busy && !active, many = models.length > 1;
      const action = active ? '<span class="model-action-caption">Current profile · answering</span>'
        : `<button type="button" class="model-switch ${ablit ? 'warning-switch' : ''}" data-model="${M.id}" data-weights="${v}" ${canSwitch ? '' : 'disabled'} title="Switch to ${name}">${ablit ? SKULL + '<span class="sr-only">Warning, modified weights: </span>' : ''}<span class="model-switch-label">Switch to ${name}</span></button>`;
      return `<div class="model-card${active ? ' is-active' : ''}${ablit ? ' is-ablit' : ''}">${many ? `<span class="model-family">${esc(M.name || M.id)}</span>` : ''}<div class="model-title"><span class="model-selector" aria-hidden="true"></span><span class="model-name" title="${name}">${many ? NAMES[v] : name}${ablit ? SKULL.replace('class="skull"', 'class="skull skull-name"') : ''}</span><span class="activity-badge">${active ? 'Active' : serving ? STATE[s.state] || s.state : 'Standby'}</span></div>
        <span class="model-readiness">${ready ? `<span class="ready-word">Ready</span> on ${allSparks()}` : '<span class="notready-word">Not ready</span> · weights incomplete'}</span>${action}</div>`;
    })).join('');
    $('menu-drop').disabled = s.switching || !(s.connections || []).length;
    $('menu-restart').disabled = !!s.switching;  // not during a start or a hang: a hang is what it is for
    const D = s.diag || {};
    $('diagnostics-button').disabled = !!D.running;
    $('diagnostics-label').textContent = D.running ? 'Collecting… (about 30 s)' : 'Capture diagnostics';
    $('diag-note').hidden = !(D.file || D.error);
    $('diag-note').innerHTML = D.error ? `<span style="color:var(--danger)">${esc(D.error)}</span>`
      : D.file ? `Last bundle: <a href="/diag/${esc(D.file)}" download>${esc(D.file)}</a> (also in ~/glm-diag on the head)` : '';
  }

  function renderTotals(s) {
    const T = s.totals || {}, L = s.live;
    const peakDate = T.peak_tps_t ? new Date(T.peak_tps_t * 1000).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : '';
    const items = [
      [L ? num(L.requests_served) : '—', 'Requests since start'],
      [num(T.requests), 'Requests · all time'],
      [compact(T.prompt_tokens), 'Prompt tokens · all time'],
      [compact(T.completion_tokens), 'Generated tokens · all time'],
      [valid(T.peak_tps) && T.peak_tps > 0 ? num(T.peak_tps, 1) : '—', 'Recorded peak · tokens/s' + (peakDate ? ' · ' + peakDate : T.peak_since ? ' · reset ' + new Date(T.peak_since * 1000).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : '')],
    ];
    $('totals-grid').innerHTML = items.map(i => `<div class="total"><strong>${i[0]}</strong><span>${esc(i[1])}</span></div>`).join('');
    $('totals-since').textContent = T.since ? 'all time since ' + new Date(T.since * 1000).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) + ' · since start resets at each model restart' : '';
  }

  /* the savings strip: the all-time tokens priced at a cloud API's list price; the figure glides between readings */
  let rateId = null;
  try { rateId = localStorage.getItem('dyno-rate'); } catch (e) {}
  const usd = (v, d = 2) => valid(v) ? '$' + v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }) : '—';
  // k: the prompt tokens the engine served from its cache, priced as cache reads the way a cloud API bills them
  const price = (r, p, c, k = 0) => ((p - k) * r.in + k * (r.cached ?? r.in) + c * r.out) / 1e6;
  function currentRate(s) {
    const R = s.rates || {}, list = R.list || [];
    return list.find(r => r.id === rateId) || list.find(r => r.id === R.default) || list[0] || null;
  }
  function allTokens(s) {  // the live all-time counts when the model answers, the saved totals when it does not
    const L = s.live, T = s.totals || {};
    return L && valid(L.all_prompt_tokens) ? [L.all_prompt_tokens, L.all_completion_tokens, L.all_cached_tokens || 0]
      : [T.prompt_tokens, T.completion_tokens, T.cached_tokens || 0];
  }
  function renderSavings(s) {
    const r = currentRate(s), [p, c, k] = allTokens(s);
    $('saved-strip').hidden = !r || !valid(p) || !valid(c);
    if ($('saved-strip').hidden) return;
    const L = s.live, R = L && L.token_rates;
    glideTo('saved', price(r, p, c, k), v => { $('saved-value').textContent = usd(v); });
    $('saved-in').textContent = usd(price(r, p, 0, k));
    $('saved-out').textContent = usd(price(r, 0, c));
    $('saved-start').textContent = L && valid(L.prompt_tokens) ? usd(price(r, L.prompt_tokens, L.tokens_generated || 0, L.cached_tokens || 0)) : '—';
    $('saved-rate-label').textContent = R && R.window_s < 590 ? `Last ${Math.max(1, Math.round(R.window_s / 60))} min` : 'Last 10 min';
    $('saved-rate').textContent = R ? '+' + usd(price(r, R.prompt_per_s, R.completion_per_s, R.cached_per_s || 0) * 3600) + ' per hour' : '—';
    $('saved-ref').textContent = `vs ${r.name} list price · $${r.in} in / $${r.cached ?? r.in} cached / $${r.out} out per 1M`;
    if (detailDialog.open && $('rate-chips')) fillSavings();
  }
  function fillSavings() {
    const r = currentRate(S), [p, c, k] = allTokens(S), L = S.live, R = L && L.token_rates, T = S.totals || {};
    const since = T.since ? new Date(T.since * 1000).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : 'the first reading';
    $('dialog-title').textContent = usd(price(r, p, c, k));
    $('dialog-description').innerHTML = `What every request since ${esc(since)} would have cost at <b>${esc(r.name)}</b>’s list price ($${r.in} in, $${r.cached ?? r.in} cached, $${r.out} out per 1M tokens). New prompt tokens are priced as input, prompt tokens the engine served from its cache as cache reads (a cloud API caches the same repeated context), and generated tokens as output.${T.cached_estimated_before ? ' Cached tokens before ' + esc(new Date(T.cached_estimated_before * 1000).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })) + ' are estimated from the current share.' : ''}`;
    $('sv-in').textContent = usd(price(r, p, 0, k)) + (p ? ` · ${Math.round(100 * k / p)}% cached` : '');
    $('sv-out').textContent = usd(price(r, 0, c));
    $('sv-rate').textContent = R ? '+' + usd(price(r, R.prompt_per_s, R.completion_per_s, R.cached_per_s || 0) * 3600) + ' per hour' : '—';
    $('sv-start').textContent = L && valid(L.prompt_tokens) ? usd(price(r, L.prompt_tokens, L.tokens_generated || 0, L.cached_tokens || 0)) : '—';
    $('rate-chips').querySelectorAll('[data-rate]').forEach(b => {
      const x = (S.rates.list || []).find(q => q.id === b.dataset.rate);
      b.setAttribute('aria-pressed', String(x === r));
      b.querySelector('b').textContent = x ? usd(price(x, p, c, k), 0) : '';
    });
  }
  function showSavings() {
    if (!S || !currentRate(S)) return;
    const cell = (id, label) => `<div><dt>${label}</dt><dd id="${id}"></dd></div>`;
    openDialog({ eyebrow: 'API spend avoided', title: '', body: '<dl class="detail-grid">' + cell('sv-in', 'Prompt side') + cell('sv-out', 'Generated side')
      + cell('sv-rate', 'Last 10 min') + cell('sv-start', 'Since model start') + '</dl><p class="eyebrow" style="margin-top:18px">Compare against</p><div class="rate-chips" id="rate-chips">'
      + (S.rates.list || []).map(x => `<button type="button" class="help-button" data-rate="${esc(x.id)}" aria-pressed="false">${esc(x.name.toUpperCase())}<b></b></button>`).join('') + '</div>' });
    fillSavings();
  }

  function renderLog(s) {
    $('log-section').hidden = !s.log;
    if (s.log) {
      $('log').textContent = s.log;
      $('log-caption').textContent = (s.action ? `glm-switch ${s.action}` : '') + (s.switching ? ' · running' : '');
    }
    const d = s.download;
    $('dl-strip').hidden = !d;
    if (d) $('dl').innerHTML = `<strong>${esc(d.what)}: ${esc(d.phase)}</strong>` + Object.entries(d.gb).map(([name, gb]) =>
      `<div class="dl-row"><span>${esc(name)}</span><span>${gb.toFixed(0)} / ${d.total_gb} GB</span></div><div class="bar"><div style="width:${Math.min(100, 100 * gb / d.total_gb).toFixed(1)}%"></div></div>`).join('');
  }

  function paint(s) {
    if (!s.state) { $('hero').textContent = s.error ? 'Status error: ' + s.error : 'Collecting the first reading…'; return; }
    S = s;
    busy = s.switching || s.state === 'starting';
    renderHeader(s); renderGauges(s); renderNodes(s); renderRequests(s); renderModels(s); renderTotals(s); renderSavings(s); renderLog(s); renderRoom(s);
  }

  async function refresh() {
    try { paint(await (await fetch('/api/status')).json()); }
    catch {
      $('pill').textContent = '?'; $('pill').className = 'pill tone-danger';
      $('hero').innerHTML = "<b>Can't reach the status service on the head Spark</b>";
      $('source-strip').className = 'source-strip is-bad';
    }
    clearTimeout(timer); timer = setTimeout(refresh, 2000);
  }

  /* the last ten minutes of tokens/s, one sample a second, from the server's own buffer */
  function drawHistory(h) {
    const pts = (h.samples || []).filter(p => p[1] != null);
    const svg = $('spark');
    if (pts.length < 2) { svg.innerHTML = ''; $('history-note').textContent = 'Collecting…'; $('history-samples').textContent = ''; return; }
    const t1 = h.samples[h.samples.length - 1][0], t0 = t1 - h.seconds;
    const max = Math.max(50, ...pts.map(p => p[1]));
    const x = t => 600 * (t - t0) / h.seconds, y = v => 50 - 46 * v / max;
    let d = '', prev = null;
    for (const p of h.samples) {  // a gap in the samples (health not answering) breaks the line
      if (p[1] == null) { prev = null; continue; }
      d += (prev && p[0] - prev <= 3 ? ' L ' : ' M ') + x(p[0]).toFixed(1) + ' ' + y(p[1]).toFixed(1);
      prev = p[0];
    }
    const area = pts.length ? `<path d="M ${x(pts[0][0]).toFixed(1)} 50 ${pts.map(p => 'L ' + x(p[0]).toFixed(1) + ' ' + y(p[1]).toFixed(1)).join(' ')} L ${x(pts[pts.length - 1][0]).toFixed(1)} 50 Z" fill="var(--accent)" opacity=".08"/>` : '';
    svg.innerHTML = `<line x1="0" y1="50" x2="600" y2="50" stroke="var(--border)" stroke-width="1"/>${area}<path d="${d}" fill="none" stroke="var(--accent)" stroke-width="1.5" vector-effect="non-scaling-stroke"/>`;
    const mean = pts.reduce((a, p) => a + p[1], 0) / pts.length;
    $('history-note').textContent = `peak ${Math.max(...pts.map(p => p[1])).toFixed(1)} · mean ${mean.toFixed(1)} tokens/s`;
    $('history-samples').textContent = pts.length < 90 ? `${pts.length} S OF DATA` : `${Math.round(pts.length / 60)} MIN OF DATA`;
  }
  async function history() {
    try { const h = await (await fetch('/api/history')).json(); drawHistory(h); drawRoom(h.room); } catch { /* the next try is in 10 s */ }
    setTimeout(history, 10000);
  }

  /* ---------- room climate: the sensor in the room, read by the head every 10 s ---------- */
  // each bar runs a little past the amber band (the units' limits) so the red ends are visible; humidity stays 0-100
  const roomEnds = (kind, z) => { const p = (z.warn[1] - z.warn[0]) * .14; return kind === 'rh' ? [Math.max(0, z.warn[0] - p), Math.min(100, z.warn[1] + p)] : [z.warn[0] - p, z.warn[1] + p]; };
  const ROOM_TONE = { green: 'success', warn: 'warning', danger: 'danger' };
  const roomWord = (kind, z, v) => {
    if (z.green[0] <= v && v <= z.green[1]) return 'In green zone';
    const low = v < z.green[0], bad = !(z.warn[0] <= v && v <= z.warn[1]);
    if (kind === 'temp_f') return low ? (bad ? 'Too cold' : 'Cool') : (bad ? 'Too hot' : 'Warm');
    return low ? (bad ? 'Too dry' : 'Dry') : (bad ? 'Too humid' : 'Humid');
  };
  const fmt1 = v => (Math.round(v * 10) / 10).toFixed(1);
  function roomScale(el, kind, z, v, hour, fmt) {
    const [a, b] = roomEnds(kind, z), pc = x => Math.max(0, Math.min(100, 100 * (x - a) / (b - a)));
    const g0 = pc(z.green[0]), g1 = pc(z.green[1]), w0 = pc(z.warn[0]), w1 = pc(z.warn[1]);
    // the bands: danger, warn, the green zone, warn, danger (hard stops, so each band reads as a block)
    const band = `linear-gradient(90deg, var(--room-danger) 0 ${w0}%, var(--room-warn) ${w0}% ${g0}%, var(--room-green) ${g0}% ${g1}%, var(--room-warn) ${g1}% ${w1}%, var(--room-danger) ${w1}% 100%)`;
    const range = hour ? `<span class="room-range" style="left:${pc(hour[0])}%;width:${Math.max(.8, pc(hour[1]) - pc(hour[0]))}%" title="this hour"></span>` : '';
    const mark = v == null ? '' : `<span class="room-marker" style="left:${pc(v)}%"></span>`;
    if (!el.firstChild) el.innerHTML = '<div class="room-track"></div><div class="room-hour"></div><div class="room-ticks"></div>';
    el.children[0].style.background = band;
    el.children[0].innerHTML = mark;
    el.children[1].innerHTML = range;
    el.children[2].innerHTML = `<span class="is-limit" style="left:${w0}%" title="limit">${fmt(z.warn[0])}</span><span style="left:${g0}%">${fmt(z.green[0])}</span>`
      + `<span style="left:${g1}%">${fmt(z.green[1])}</span><span class="is-limit" style="left:${w1}%" title="limit">${fmt(z.warn[1])}</span>`;
  }
  function renderRoom(s) {
    const R = s.room, sec = $('room-section');
    sec.hidden = !R;
    if (!R) return;
    const r = R.reading, Z = R.zones, host = (R.url || '').replace(/^https?:\/\//, '').replace(/\/$/, '');
    sec.classList.toggle('is-stale', !!r && !R.ok);
    $('room-caption').textContent = !r ? (R.error ? `Sensor ${host} not answering` : `Waiting for the sensor at ${host}…`)
      : `Sensor ${host} · ${R.ok ? 'read ' + (R.age_s < 2 ? 'just now' : R.age_s + ' s ago') : 'no reading for ' + dur(R.age_s)}`;
    const chip = (id, kind, v, zn) => {
      const c = $(id);
      if (v == null) { c.textContent = '—'; c.className = 'room-chip tone-muted'; return; }
      c.textContent = R.ok ? roomWord(kind, Z[kind], v) : 'Stale';
      c.className = 'room-chip tone-' + (R.ok ? ROOM_TONE[zn] : 'muted');
    };
    const tf = r ? r.temp_f : null, rh = r ? r.humidity : null;
    $('room-temp-value').innerHTML = tf == null ? '—' : `${fmt1(tf)}<small>°F</small>`;
    $('room-temp-alt').textContent = r ? fmt1(r.temp_c) + ' °C' : '';
    $('room-rh-value').innerHTML = rh == null ? '—' : `${Math.round(rh)}<small>%</small>`;
    $('room-temp-value').className = 'tone-' + (r && R.ok ? ROOM_TONE[r.temp_zone] : 'muted');
    $('room-rh-value').className = 'tone-' + (r && R.ok ? ROOM_TONE[r.rh_zone] : 'muted');
    chip('room-temp-chip', 'temp_f', tf, r && r.temp_zone);
    chip('room-rh-chip', 'rh', rh, r && r.rh_zone);
    roomScale($('room-temp-scale'), 'temp_f', Z.temp_f, tf, R.hour && R.hour.temp_f, v => v + '°');
    roomScale($('room-rh-scale'), 'rh', Z.rh, rh, R.hour && R.hour.rh, v => v + '%');
    const H = R.hour;
    $('room-trend-note').textContent = H ? `${fmt1(H.temp_f[0])}–${fmt1(H.temp_f[1])} °F` : '';
    $('room-trend-foot').textContent = H ? `Humidity ${Math.round(H.rh[0])}–${Math.round(H.rh[1])}% · ${H.span_s < 3000 ? Math.max(1, Math.round(H.span_s / 60)) + ' min' : '1 h'} of readings` : 'Collecting…';
  }
  /* the hour's temperature line over the green zone; the y range follows the data so a 1° drift is visible */
  function drawRoom(h) {
    const svg = $('room-spark'), pts = (h && h.samples) || [];
    if (!S || !S.room || pts.length < 2) { svg.innerHTML = ''; return; }
    const z = S.room.zones.temp_f.green, t1 = pts[pts.length - 1][0];
    const span = Math.max(120, Math.min(h.seconds, t1 - pts[0][0])), t0 = t1 - span;  // the axis grows with the data, up to an hour
    const vs = pts.map(p => p[1]);
    let lo = Math.min(...vs) - 1.5, hi = Math.max(...vs) + 1.5;
    if (hi - lo < 4) { const m = (hi + lo) / 2; lo = m - 2; hi = m + 2; }
    const x = t => (296 * (t - t0) / span).toFixed(1), y = v => (60 - 56 * (v - lo) / (hi - lo)).toFixed(1);
    const gy1 = Math.max(lo, Math.min(hi, z[1])), gy0 = Math.max(lo, Math.min(hi, z[0]));
    const green = gy1 > gy0 ? `<rect x="0" width="300" y="${y(gy1)}" height="${(y(gy0) - y(gy1)).toFixed(1)}" fill="var(--success)" opacity=".10"/>` : '';
    const edge = v => v > lo && v < hi ? `<line x1="0" x2="300" y1="${y(v)}" y2="${y(v)}" stroke="var(--success)" stroke-dasharray="3 4" opacity=".55" vector-effect="non-scaling-stroke"/>` : '';
    let d = '', prev = null;
    for (const p of pts) { d += (prev && p[0] - prev <= 45 ? ' L ' : ' M ') + x(p[0]) + ' ' + y(p[1]); prev = p[0]; }
    const last = pts[pts.length - 1];
    svg.innerHTML = `${green}${edge(z[0])}${edge(z[1])}<path d="${d}" fill="none" stroke="var(--text)" stroke-width="1.6" vector-effect="non-scaling-stroke"/>`
      + `<circle cx="${x(last[0])}" cy="${y(last[1])}" r="2.6" fill="var(--text)"/>`;
  }
  function showRoom() {
    const R = S && S.room; if (!R) return;
    const r = R.reading, Z = R.zones;
    openDialog({ eyebrow: 'Room climate', title: r ? `${fmt1(r.temp_f)} °F · ${Math.round(r.humidity)}%` : 'No reading yet',
      tone: r && R.ok ? ({ green: null, warn: 'warning', danger: 'danger' })[r.temp_zone] : 'warning',
      description: `The temperature and humidity sensor at ${esc(R.url)}, read by the head Spark every ${R.every_s} s. The Sparks pull this air through their coolers, so a warm room means hotter GPUs and, near the limit, slower clocks.`,
      body: rows([['Temperature', r ? `${fmt1(r.temp_f)} °F (${fmt1(r.temp_c)} °C)` : '—'], ['Humidity', r ? Math.round(r.humidity) + '% relative' : '—'],
        ['Last reading', r ? (R.ok ? R.age_s + ' s ago' : dur(R.age_s) + ' ago (stale)') : '—'],
        ['This hour', R.hour ? `${fmt1(R.hour.temp_f[0])}–${fmt1(R.hour.temp_f[1])} °F · ${Math.round(R.hour.rh[0])}–${Math.round(R.hour.rh[1])}%` : '—'],
        ['Temperature green zone', `${Z.temp_f.green[0]}–${Z.temp_f.green[1]} °F`], ['Temperature limits (red outside)', `${Z.temp_f.warn[0]}–${Z.temp_f.warn[1]} °F`],
        ['Humidity green zone', `${Z.rh.green[0]}–${Z.rh.green[1]}%`], ['Humidity limits (red outside)', `${Z.rh.warn[0]}–${Z.rh.warn[1]}%`]].concat(R.error ? [['Last sensor error', R.error]] : []))
        + '<div class="detail-note"><strong>NVIDIA\'s limits for a DGX Spark:</strong> operating temperature 5–30 °C (41–86 °F), humidity 10–90% with no condensation. Red means outside those limits. Amber is inside them but close: near 86 °F the GPUs run hot and slow their clocks under a long load; under 20% humidity static is more likely.</div>'
        + '<div class="detail-note">The zones are set in the head\'s <code>config.env</code>: <code>ROOM_TEMP_GREEN_F</code> and <code>ROOM_RH_GREEN</code> for green, <code>ROOM_TEMP_WARN_F</code> and <code>ROOM_RH_WARN</code> for the limits.</div>' });
  }

  /* ---------- dialogs and actions ---------- */
  function openDialog(c) {
    if (detailDialog.open) detailDialog.close();
    detailOpener = document.activeElement;
    $('dialog-eyebrow').textContent = c.eyebrow || 'Detail';
    $('dialog-eyebrow').className = 'eyebrow' + (c.tone ? ' tone-' + c.tone : '');
    $('dialog-title').textContent = c.title;
    $('dialog-description').innerHTML = c.description || '';
    $('dialog-body').innerHTML = c.body || '';
    $('dialog-actions').replaceChildren();
    (c.actions || [{ label: 'Close', kind: 'secondary', action: () => detailDialog.close() }]).forEach(item => {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'button ' + (item.kind || 'secondary') + '-button';
      b.innerHTML = item.html || esc(item.label); b.addEventListener('click', item.action); $('dialog-actions').appendChild(b);
    });
    detailDialog.showModal();
  }
  const rows = items => '<dl class="detail-grid">' + items.map(i => `<div><dt>${esc(i[0])}</dt><dd>${esc(i[1])}</dd></div>`).join('') + '</dl>';
  function confirmDialog(c) {  // resolves true when the confirm button is pressed
    return new Promise(resolve => {
      let ok = false;
      openDialog(Object.assign({}, c, { actions: [
        { label: 'Cancel', kind: 'secondary', action: () => detailDialog.close() },
        { label: c.confirm, kind: c.kind || 'danger', action: () => { ok = true; detailDialog.close(); } },
      ] }));
      detailDialog.addEventListener('close', () => resolve(ok), { once: true });
    });
  }
  async function post(path, body) {
    const r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-GLM-Switch': '1' }, body: JSON.stringify(body) });
    return r.json();
  }

  function showNode(i) {
    const n = (S && S.nodes || [])[i]; if (!n) return;
    const st = nodeStatus(n);
    openDialog({ eyebrow: n.role, title: n.name, description: n.reachable ? 'Read over ssh a few seconds ago.' : 'The head could not reach this Spark over the ring.',
      body: rows([['Status', st.label], ['Model container', n.model || '—'], ['GPU utilization', n.gpu_pct != null ? n.gpu_pct + '%' : '—'], ['Temperature', n.temp_c != null ? n.temp_c + ' °C' : '—'],
        ['Clock', n.clock_mhz != null ? num(Number(n.clock_mhz)) + ' MHz' : '—'], ['Free memory', n.mem_free_gib != null ? n.mem_free_gib + ' GiB' : '—'], ['Ring cables with a link', n.cables_up != null ? n.cables_up + ' / 2' : '—'], ['Up for', upfor(n.uptime_s)]])
        + '<div class="detail-note">On a DGX Spark the GPU and the CPU share the same 128 GB, so <em>free memory</em> is the headroom for a big prompt\'s buffers; under a few GiB the model process starts swapping. The head carries the API, the vision tower and the kept prompts, so it runs tighter than the workers.</div>' });
  }
  function showInterconnect() {
    const L = S && S.live, G = L && L.progress;
    openDialog({ eyebrow: 'Interconnect', title: 'The ring cables', description: `What the engine moves between ${theSparks()} over the CX7 cables (RDMA), read from the InfiniBand counters once a second and averaged over 4 s.`,
      body: rows([['Now', L && L.cable_mb_s != null ? (L.cable_mb_s >= 1000 ? (L.cable_mb_s / 1000).toFixed(2) + ' GB/s' : L.cable_mb_s + ' MB/s') : '—'], ['Engine', G ? G.state : '—'], ['Streams filling / decoding', G ? `${G.filling} / ${G.decoding}` : '—'], ['Stalled for', G && G.stalled_s ? G.stalled_s + ' s' : '—']])
        + '<div class="detail-note"><strong>Idle:</strong> 0 · <strong>a reply being written:</strong> about 0.5 GB/s (one or two at once) · <strong>a prompt being read:</strong> about 2.3 GB/s · <strong>prompt plus replies:</strong> 1.8–1.9 GB/s.</div><div class="detail-note">This is how the page tells a long prompt from a hang: a prompt loading keeps the cables busy, a stalled engine shows nothing moving for 30 s while it still holds work.</div>' });
  }
  function showRequestHelp() {
    openDialog({ eyebrow: 'Requests', title: 'What the states mean', description: 'Every client connection to the model server, from the kernel\'s TCP counters.',
      body: '<div class="detail-note"><strong>Streaming:</strong> reply bytes are flowing to the client.</div><div class="detail-note"><strong>Waiting for reply:</strong> nothing but headers sent yet — the prompt is being read (<em>prompt loading</em>, about 2.5k tokens/s on three Sparks, so a 300k-token prompt takes about two minutes), it is queued, or it is a non-streaming request still being answered. <em>Engine stalled</em> means nothing has moved over the cables for 30 s with work held.</div><div class="detail-note"><strong>Reply paused:</strong> a reply of over 4 KB that has not moved for 3 s. The server closes a chat connection when its reply ends, so an open one is still being answered; a pause while another prompt loads is normal.</div><div class="detail-note"><strong>Client gone:</strong> the client hung up but its request still holds a lane.</div><div class="detail-note"><strong>Idle:</strong> a connection with no request on it, like a health poller.</div><div class="detail-note"><strong>Between requests</strong> (dashed): a client seen in the last 30 s with no connection open right now. Clients that send short requests (a cached prompt can be answered in seconds, each on a new connection) are often between two of them when the list is read, every 5 s; the meters, read every second, still show their work. Nothing to drop.</div><div class="detail-note"><strong>Drop</strong> closes that connection from the head; the server cancels its request within seconds and the others keep going. The client sees an error and may send it again.</div>' });
  }

  async function resetPeak() {
    const T = (S && S.totals) || {};
    const ok = await confirmDialog({ eyebrow: 'Recorded peak', title: 'Reset the peak tokens/s?', confirm: 'Reset peak',
      description: (valid(T.peak_tps) && T.peak_tps > 0 ? `The recorded peak of ${num(T.peak_tps, 1)} tokens/s is forgotten` : 'The recorded peak is forgotten') + ' and the next readings set a new one. The other totals are kept.' });
    if (!ok) return;
    try {
      const r = await post('/api/reset-peak', {});
      notify(r.ok ? 'Peak reset. The next 5-second window sets the new one.' : r.message || 'Could not reset the peak', r.ok ? '' : 'danger');
    } catch (e) { notify('Could not reach the page server', 'danger'); }
    refresh();
  }

  async function dropPeer(peer) {
    const C = S && S.connections || [];
    const c = C.find(x => x.peer === peer);
    const ok = await confirmDialog(peer === 'all'
      ? { eyebrow: 'Unstick · step 02', tone: 'danger', title: `Drop all ${C.length} connection(s)?`, description: 'Every running request is cancelled within seconds; the clients see an error and may retry. The model keeps running.', confirm: 'Drop all' }
      : { eyebrow: 'Drop one request', tone: 'danger', title: `Drop ${c ? c.client : peer}?`, description: `Closes ${esc(peer)} from the head. Its request is cancelled; the client sees an error. Other requests keep going.`, confirm: 'Drop it' });
    if (!ok) return;
    const j = await post('/api/drop', { peer });
    said((j.ok ? '' : 'Drop failed: ') + j.message);
    notify(j.message, j.ok ? '' : 'danger');
    refresh();
  }
  async function restart() {
    let n = 0;
    try {  // a fresh count: the page's can be 2 s old
      const L = (await (await fetch('/api/status')).json()).live;
      n = L ? (L.requests_running || 0) + (L.requests_waiting || 0) : 0;
    } catch {}
    const ok = await confirmDialog({ eyebrow: 'Unstick · step 03', tone: 'danger', title: 'Restart the model?', confirm: 'Restart model',
      description: `The same weights are reloaded on ${allSparks()}: about ${(S || {}).model === 'deepseek' ? '5–10' : '2–3'} minutes with no model; clients get connection errors meanwhile.` + (n ? ` <strong>${n} request(s) running or queued are cut off.</strong>` : ' No request is running right now.'),
      body: '<div class="detail-note">Only for a real hang: a dropped request that still counts as running after 30 s, or the API not answering. Capture diagnostics first if you have not.</div>' });
    if (!ok) return;
    const j = await post('/api/restart', { force: n > 0 });  // the confirm named what it cuts off; more since then and it refuses
    said(j.message);
    if (!j.ok || j.message !== 'started') notify(j.message, 'danger');
    busy = true; refresh();
  }
  async function diag() {
    const j = await post('/api/diag', {});
    said(j.ok ? 'Collecting diagnostics…' : j.message);
    notify(j.ok ? 'Collecting diagnostics: metrics, connections and every Spark\'s logs (about 30 s).' : j.message, j.ok ? '' : 'danger');
    refresh();
  }
  async function go(model, target) {
    const ablit = target === 'ablit', s = S || {}, name = label(s, model, target);
    const other = s.model && s.model !== 'none' && s.model !== model;
    const ok = await confirmDialog({ eyebrow: ablit ? 'Warning · model change' : 'Model change', tone: ablit ? 'warning' : '', kind: ablit ? 'warning' : 'primary',
      title: `Switch to ${name}?`, confirm: `Switch to ${name}`,
      description: `The model stops for ${DOWNTIME[model] || DOWNTIME.glm} while ${other ? MODEL_NAMES[model] || model : 'the other weights'} load${other ? 's' : ''} on ${allSparks()}; clients get connection errors meanwhile. ${other ? 'Every model answers at the same address and to the same model names, so the agents keep working; they get a different model.' : 'Both profiles answer to the same name, so nothing else changes.'} If the new one fails to start, it goes back by itself.`,
      body: (ablit ? `<div class="model-warning-note">${SKULL}<p><strong>Ablit is the modified weights.</strong> Make sure that is what you want serving before confirming.</p></div>` : '')
        + ($('force').checked ? '<div class="detail-note"><strong>Running requests will be cut off</strong> (the box under the profiles is ticked).</div>' : '<div class="detail-note">If requests are running the switch refuses; tick the box under the profiles to cut them off.</div>') });
    if (!ok) return;
    const j = await post('/api/switch', { model, target, force: $('force').checked });
    said(j.message);
    if (!j.ok || j.message !== 'started') notify(j.message, 'danger');
    busy = true; refresh();
  }

  /* ---------- wiring ---------- */
  function closeRecovery(focus) { recoveryMenu.hidden = true; recoveryButton.setAttribute('aria-expanded', 'false'); if (focus) recoveryButton.focus(); }
  $('nodes-grid').addEventListener('click', e => { const b = e.target.closest('[data-node-index]'); if (b) showNode(Number(b.dataset.nodeIndex)); });
  $('model-grid').addEventListener('click', e => { const b = e.target.closest('[data-model]'); if (b && !b.disabled) go(b.dataset.model, b.dataset.weights); });
  $('request-list').addEventListener('click', e => { const b = e.target.closest('button.drop-button'); if (b && !b.disabled) dropPeer(b.dataset.peer); });
  $('request-help').addEventListener('click', showRequestHelp);
  $('reset-peak').addEventListener('click', resetPeak);
  $('requests-tile').addEventListener('click', () => $('request-heading').scrollIntoView({ behavior: 'smooth', block: 'start' }));
  $('interconnect-tile').addEventListener('click', showInterconnect);
  $('room-body').addEventListener('click', showRoom);
  $('saved-compare').addEventListener('click', showSavings);
  $('dialog-body').addEventListener('click', e => {  // a model chip in the savings dialog: compare against it, in this browser
    const b = e.target.closest('[data-rate]'); if (!b || !S) return;
    rateId = b.dataset.rate;
    try { localStorage.setItem('dyno-rate', rateId); } catch (err) {}
    renderSavings(S);
  });
  $('diagnostics-button').addEventListener('click', diag);
  recoveryButton.addEventListener('click', () => { const opening = recoveryMenu.hidden; recoveryMenu.hidden = !opening; recoveryButton.setAttribute('aria-expanded', String(opening)); if (opening) recoveryMenu.querySelector('button').focus(); });
  recoveryMenu.addEventListener('click', e => { const b = e.target.closest('[data-action]'); if (!b || b.disabled) return; closeRecovery(false); if (b.dataset.action === 'diagnostics') diag(); else if (b.dataset.action === 'drop') dropPeer('all'); else restart(); });
  recoveryMenu.addEventListener('keydown', e => { const items = Array.from(recoveryMenu.querySelectorAll('button')); const i = items.indexOf(document.activeElement); let n = null; if (e.key === 'ArrowDown') n = (i + 1) % items.length; if (e.key === 'ArrowUp') n = (i + items.length - 1) % items.length; if (e.key === 'Home') n = 0; if (e.key === 'End') n = items.length - 1; if (n !== null) { e.preventDefault(); items[n].focus(); } });
  document.addEventListener('click', e => { if (!e.target.closest('.recovery-wrap')) closeRecovery(false); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !recoveryMenu.hidden) { e.preventDefault(); closeRecovery(true); } });
  document.querySelector('.dialog-close').addEventListener('click', () => detailDialog.close());
  detailDialog.addEventListener('close', () => { if (detailOpener && detailOpener.isConnected && !detailOpener.closest('[hidden]')) detailOpener.focus(); });
  $('open-settings').addEventListener('click', () => { settingsOpener = document.activeElement; syncTheme(); settingsDialog.showModal(); });
  document.querySelectorAll('.settings-close').forEach(b => b.addEventListener('click', () => settingsDialog.close()));
  settingsDialog.addEventListener('close', () => { if (settingsOpener && settingsOpener.isConnected) settingsOpener.focus(); });
  function syncTheme() { const cur = document.documentElement.getAttribute('data-theme'); document.querySelectorAll('input[name="theme"]').forEach(i => { i.checked = i.value === cur; }); }
  document.querySelectorAll('input[name="theme"]').forEach(i => i.addEventListener('change', () => {
    if (!i.checked || THEMES.indexOf(i.value) < 0) return;
    document.documentElement.setAttribute('data-theme', i.value);
    try { localStorage.setItem('dyno-theme', i.value); } catch {}
  }));

  gaugeThroughput(null, null);
  $('gpu-gauge').innerHTML = DynoGauges.percent({ value: null, label: 'AVG GPU', unavailable: true });
  $('memory-gauge').innerHTML = DynoGauges.percent({ value: null, label: 'FREE', unavailable: true });
  refresh();
  history();
}());

/* Reports controller (from the Reports v1.1 packet's reference): every value comes from GET /api/reports, the page's
   recorded one-minute history. No fixture, no made-up fallback: a failed request shows an error. */
(function (global) {
  'use strict';
  var H = global.DynoSummary, themes = ['carbon-lime','carbon-orange','midnight-ice','ivory-crimson'];
  var params = new URLSearchParams(global.location.search), REFRESH_MS = 60000;
  function hasRange(value) { return typeof value === 'string' && Object.prototype.hasOwnProperty.call(H.ranges,value); }
  var range = hasRange(params.get('range')) ? params.get('range') : '24h';
  var theme = document.documentElement.getAttribute('data-theme') || 'carbon-lime';
  var state = 'loading', meta = {}, seq = 0, refreshTimer, wantNode = params.get('node');
  var nodeId = 'all', response = null, summary, charts = {}, tablePage = 0, tableSeries = 'cluster', pageSize = 12, toastTimer;
  var chartIds = ['throughput-chart','temperature-chart','gpu-chart','volume-chart'];
  var months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  function el(id) { return document.getElementById(id); }
  function finite(v) { return typeof v === 'number' && Number.isFinite(v); }
  function number(v, digits) { return finite(v) ? v.toLocaleString('en-US',{minimumFractionDigits:digits||0,maximumFractionDigits:digits||0}) : '—'; }
  function percent(v) { return number(v,1)+'%'; }
  function esc(v) { return String(v == null ? '' : v).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];}); }
  function utc(t, full) { var d = new Date(t); return String(d.getUTCDate()).padStart(2,'0')+' '+months[d.getUTCMonth()]+(full?' '+d.getUTCFullYear():'')+' · '+d.toISOString().slice(11,16); }
  function duration(seconds) { return seconds >= 86400 ? number(seconds/86400)+' day' : seconds >= 3600 ? number(seconds/3600)+' hr' : number(seconds/60)+' min'; }
  function setText(id, value) { el(id).textContent = value; }
  function announce(message) { setText('report-announcer', message); }
  function toast(message) { setText('toast',message); el('toast').hidden=false; clearTimeout(toastTimer); toastTimer=setTimeout(function(){el('toast').hidden=true;},3500); }
  function syncURL() { try { var url=new URL(global.location.href); url.searchParams.set('range',range);if(nodeId==='all')url.searchParams.delete('node');else url.searchParams.set('node',nodeId);global.history.replaceState(null,'',url); } catch(error) { /* the controls still work */ } }
  function chosenNodes() { return !response ? [] : response.nodes.filter(function(n){return nodeId==='all'||n.id===nodeId;}); }
  function nodeIndex(id) { return response.nodes.findIndex(function(n){return n.id===id;}); }
  function nodeColor(index) { return 'var(--chart-node-'+index+')'; }
  function dash(index) { return index===1?'6 4':index===2?'2 4':''; }
  function lineSwatch(index, className) { return '<svg class="'+(className||'')+'" viewBox="0 0 20 6" fill="none" aria-hidden="true"><path d="M0 3h20" stroke="'+nodeColor(index)+'" stroke-width="2"'+(dash(index)?' stroke-dasharray="'+dash(index)+'"':'')+'/></svg>'; }
  // The state follows the data: no coverage at all is empty, under 99% on any metric is partial.
  function load() {
    summary = null;
    if (!response || state === 'loading' || state === 'error') return;
    var s = H.summarize(response, nodeId), c = s.coverage;
    var least = Math.min(c.throughput, c.generatedTokens, c.completedRequests, c.gpuPct, c.tempC);
    var most = Math.max(c.throughput, c.generatedTokens, c.completedRequests, c.gpuPct, c.tempC);
    state = most <= 0 ? 'empty' : least < 99 ? 'partial' : 'populated';
    summary = state === 'empty' ? null : s;
  }
  function fetchReport(quiet) {
    var mine = ++seq, key = range;
    clearTimeout(refreshTimer);
    if (!quiet) { state = 'loading'; render(); }
    fetch('/api/reports?range=' + encodeURIComponent(key), {cache: 'no-store'}).then(function (r) {
      return r.json().then(function (body) { if (!r.ok) throw new Error(body.error || ('HTTP ' + r.status)); return body; });
    }).then(function (body) {
      if (mine !== seq) return;  // a newer range was asked for meanwhile
      response = body.report; meta = {since: body.collecting_since, error: body.collector_error, zones: body.room_zones || null};
      if (nodeId !== 'all' && !response.nodes.some(function (n) { return n.id === nodeId; })) nodeId = 'all';
      syncNodeOptions(); state = 'populated'; render(quiet);
    }).catch(function (err) {
      if (mine !== seq) return;
      if (quiet && response) { refreshTimer = setTimeout(function () { fetchReport(true); }, REFRESH_MS); return; }  // keep what is shown
      response = null; meta = {error: String(err && err.message || err), zones: meta.zones}; state = 'error'; render();
    }).then(function () {
      if (mine === seq && state !== 'error') refreshTimer = setTimeout(function () { fetchReport(true); }, REFRESH_MS);
    });
  }
  function syncNodeOptions() {
    var sel = el('node-filter'), have = Array.prototype.map.call(sel.options, function (o) { return o.value; }).join(',');
    var want = ['all'].concat(response.nodes.map(function (n) { return n.id; })).join(',');
    if (have === want) return;
    sel.replaceChildren(new Option('All nodes', 'all'));
    response.nodes.forEach(function (n) { sel.appendChild(new Option(n.id + ' · ' + n.role, n.id)); });
    if (wantNode && response.nodes.some(function (n) { return n.id === wantNode; })) { nodeId = wantNode; wantNode = null; }
    sel.value = nodeId;
  }
  function putKPI(id,value,unit,accent) { el(id).innerHTML=esc(value)+(unit?'<span class="number-unit">'+esc(unit)+'</span>':''); if(accent)el(id).classList.add('accent'); }
  function renderSummary() {
    if(!summary){['tokens-value','requests-value','gpu-value','temp-value'].forEach(function(id){setText(id,'—');});['tokens-note','requests-note','gpu-note','temp-note'].forEach(function(id){setText(id,state==='loading'?'Loading…':'No observations');});setText('gpu-scope',nodeId==='all'?'All nodes':nodeId);setText('temp-scope',nodeId==='all'?'All nodes':nodeId);return;}
    var total=summary.generatedTokens, scale=total>=1e9?1e9:total>=1e6?1e6:total>=1e3?1e3:1;
    putKPI('tokens-value',number(finite(total)?total/scale:null,scale===1?0:2),scale===1e9?'B':scale===1e6?'M':scale===1e3?'k':'');
    el('tokens-value').title=number(total)+' generated tokens'; putKPI('requests-value',number(summary.completedRequests),'');putKPI('gpu-value',number(summary.avgGpuPct,1),'%');putKPI('temp-value',number(summary.maxTempC,1),'°C');
    setText('tokens-note',percent(summary.coverage.generatedTokens)+' observed');setText('requests-note',percent(summary.coverage.completedRequests)+' observed');
    setText('gpu-scope',nodeId==='all'?'All '+response.nodes.length+' nodes':nodeId);setText('gpu-note',percent(summary.coverage.gpuPct)+' observed');
    setText('temp-scope',summary.maxTempNodeId||'No observation');setText('temp-note',summary.maxTempAt?utc(summary.maxTempAt,false)+' UTC':'—');
  }
  function gaugePoints(points,key) { return points.map(function(p){var s=p[key];return {t:p.t,span_s:p.span_s,value:s.mean,min:s.min,max:s.max,coverage:p.span_s?s.coverage_s/p.span_s*100:0};}); }
  function volumePoints() {
    var points=response.cluster, target=range==='1h'?30:range==='6h'?36:range==='24h'?24:range==='7d'?28:30;
    var groupSize=Math.max(1,Math.ceil(points.length/target)), result=[];
    for(var i=0;i<points.length;i+=groupSize){var group=points.slice(i,i+groupSize), total=0, covered=0, span=0, any=false;group.forEach(function(p){span+=p.span_s;covered+=p.generated_tokens.coverage_s;if(finite(p.generated_tokens.total)){total+=p.generated_tokens.total;any=true;}});result.push({t:group[0].t,span_s:span,value:any?total:null,coverage:span?covered/span*100:0});}
    return result;
  }
  function draw(id,spec) { if(charts[id])charts[id].update(spec);else charts[id]=global.DynoCharts.create(el(id),spec); }
  function nodeSeries(key) { return chosenNodes().map(function(n){var series=response.node_series.find(function(s){return s.node_id===n.id;}), index=nodeIndex(n.id);return {name:n.id,color:nodeColor(index),dash:dash(index),points:gaugePoints(series.points,key)};}); }
  function renderCharts() {
    var available=!!summary;
    if(!available){
      chartIds.forEach(function(id){if(charts[id]){charts[id].destroy();delete charts[id];}var title=state==='loading'?'Loading history…':state==='empty'?'No history in this range':'History unavailable';var detail=state==='loading'?'Fetching aggregate buckets':state==='empty'?'Choose another range or collect history.':'Try loading the report again.';el(id).innerHTML='<div class="chart-placeholder">'+(state==='loading'?'<div class="loading-line"></div>':'<svg viewBox="0 0 40 30" fill="none" stroke="currentColor" stroke-width="1.2" aria-hidden="true"><path d="M2 2v25h35M8 19h25" stroke-dasharray="3 3"/><path d="m15 8 10 10m0-10L15 18"/></svg>')+'<strong>'+title+'</strong><span>'+detail+'</span></div>';});
      ['throughput-summary','temperature-summary','utilization-summary','volume-summary'].forEach(function(id){setText(id,state==='loading'?'Waiting for observations':'No observations in the selected window');});setText('throughput-coverage','—');setText('volume-coverage','—');renderLegends();return;
    }
    setText('throughput-summary','Mean '+number(summary.avgThroughput,1)+' tok/s · observed peak '+number(summary.peakThroughput,1)+' tok/s');
    setText('temperature-summary','Observed maximum '+number(summary.maxTempC,1)+' °C · '+percent(summary.coverage.tempC)+' coverage');
    setText('utilization-summary','Time-weighted mean '+number(summary.avgGpuPct,1)+'% · '+percent(summary.coverage.gpuPct)+' coverage');
    var volumes=volumePoints();setText('volume-summary',duration(volumes[0].span_s)+' bars · '+number(summary.generatedTokens)+' generated tokens');
    setText('throughput-coverage',percent(summary.coverage.throughput)+' coverage');setText('volume-coverage',percent(summary.coverage.generatedTokens)+' coverage');
    var base={start:response.range.start,end:response.range.end};
    draw('throughput-chart',Object.assign({},base,{title:'Inference throughput',summary:el('throughput-summary').textContent,unit:'tok/s',unitLabel:'TOK/S',decimals:1,min:0,envelope:true,series:[{name:'Cluster',color:'var(--accent)',points:gaugePoints(response.cluster,'throughput')}]}));
    draw('temperature-chart',Object.assign({},base,{title:'GPU temperature',summary:el('temperature-summary').textContent,unit:'°C',unitLabel:'°C',decimals:1,series:nodeSeries('temp_c')}));
    draw('gpu-chart',Object.assign({},base,{title:'GPU utilization',summary:el('utilization-summary').textContent,unit:'%',unitLabel:'GPU %',decimals:1,min:0,max:100,series:nodeSeries('gpu_pct')}));
    draw('volume-chart',Object.assign({},base,{title:'Generated-token volume',summary:el('volume-summary').textContent,unit:'tokens',unitLabel:'TOKENS',decimals:0,min:0,kind:'bar',series:[{name:'Cluster',color:'var(--accent)',points:volumes}]}));
    renderLegends();
  }

  /* ---------- room climate: the sensor in the Spark room, with its green zone ---------- */
  var roomCharts = ['room-temp-chart','room-rh-chart'];
  function zoneTone(v, z) { return !finite(v) ? '' : v >= z.green[0] && v <= z.green[1] ? 'tone-success' : v >= z.warn[0] && v <= z.warn[1] ? 'tone-warning' : 'tone-danger'; }
  function roomKPI(label, value, unit, tone, note) { return '<div class="room-kpi"><span>'+esc(label)+'</span><strong class="'+tone+'">'+esc(value)+(unit&&value!=='—'?'<small>'+esc(unit)+'</small>':'')+'</strong><em>'+esc(note)+'</em></div>'; }
  function roomPlaceholder(id, title, detail) { if(charts[id]){charts[id].destroy();delete charts[id];} el(id).innerHTML='<div class="chart-placeholder"><strong>'+esc(title)+'</strong><span>'+esc(detail)+'</span></div>'; }
  function renderRoom() {
    var Z = meta.zones, sec = el('room-reports');
    sec.hidden = !Z;
    if (!Z) { roomCharts.forEach(function(id){ if(charts[id]){charts[id].destroy();delete charts[id];} }); return; }
    setText('room-reports-caption','The sensor in the Spark room, read every 10 s. The shaded band is the green zone ('+Z.temp_f.green[0]+'–'+Z.temp_f.green[1]+' °F, '+Z.rh.green[0]+'–'+Z.rh.green[1]+'% RH); the limits are '+Z.temp_f.warn[0]+'–'+Z.temp_f.warn[1]+' °F and '+Z.rh.warn[0]+'–'+Z.rh.warn[1]+'%, NVIDIA\'s rating for a DGX Spark.');
    setText('room-temp-band','Green zone '+Z.temp_f.green[0]+'–'+Z.temp_f.green[1]+' °F'); setText('room-rh-band','Green zone '+Z.rh.green[0]+'–'+Z.rh.green[1]+'%');
    var shown = response && response.room && state !== 'loading' && state !== 'error', room = shown ? response.room : [];
    var total = shown ? (Date.parse(response.range.end) - Date.parse(response.range.start)) / 1000 : 0;
    var t = H.gaugeSummary(room,'temp_f'), r = H.gaugeSummary(room,'humidity'), tg = H.gaugeSummary(room,'temp_green'), rg = H.gaugeSummary(room,'rh_green');
    if (!t.coverage_s) {
      el('room-kpis').innerHTML = roomKPI('Mean temperature','—','','','—')+roomKPI('Peak temperature','—','','','—')+roomKPI('Mean humidity','—','','','—')+roomKPI('Time in green zone','—','','','—');
      var why = state==='loading' ? ['Loading…',''] : state==='error' ? ['History unavailable','Try loading the report again.'] : ['No room readings in this range','Room readings are recorded from 28 Nov 2026 on.'];
      roomCharts.forEach(function(id){ roomPlaceholder(id, why[0], why[1]); });
      ['room-temp-summary','room-rh-summary','room-temp-coverage','room-rh-coverage'].forEach(function(id){ setText(id,'—'); });
      return;
    }
    var cov = H.percentage(t.coverage_s, total), worst = Math.min(tg.mean, rg.mean);
    el('room-kpis').innerHTML =
      roomKPI('Mean temperature', number(t.mean,1), '°F', zoneTone(t.mean,Z.temp_f), number(t.min,1)+'–'+number(t.max,1)+' °F observed')
      + roomKPI('Peak temperature', number(t.max,1), '°F', zoneTone(t.max,Z.temp_f), t.max_at ? utc(t.max_at,false)+' UTC' : 'time not recorded')
      + roomKPI('Mean humidity', number(r.mean,0), '%', zoneTone(r.mean,Z.rh), number(r.min,0)+'–'+number(r.max,0)+'% observed')
      + roomKPI('Time in green zone', number(worst,1), '%', worst >= 99.95 ? 'tone-success' : worst >= 90 ? 'tone-warning' : 'tone-danger', 'temp '+number(tg.mean,1)+'% · humidity '+number(rg.mean,1)+'% · '+percent(cov)+' observed');
    setText('room-temp-summary','Mean '+number(t.mean,1)+' °F · range '+number(t.min,1)+'–'+number(t.max,1)+' °F · '+number(tg.mean,1)+'% of the time in the green zone');
    setText('room-rh-summary','Mean '+number(r.mean,0)+'% · range '+number(r.min,0)+'–'+number(r.max,0)+'% · '+number(rg.mean,1)+'% of the time in the green zone');
    setText('room-temp-coverage',percent(cov)+' coverage'); setText('room-rh-coverage',percent(H.percentage(r.coverage_s,total))+' coverage');
    var base = {start:response.range.start,end:response.range.end};
    draw('room-temp-chart',Object.assign({},base,{title:'Room temperature',summary:el('room-temp-summary').textContent,unit:'°F',unitLabel:'°F',decimals:1,envelope:true,band:{from:Z.temp_f.green[0],to:Z.temp_f.green[1]},series:[{name:'Room',color:'var(--accent)',points:gaugePoints(room,'temp_f')}]}));
    draw('room-rh-chart',Object.assign({},base,{title:'Room humidity',summary:el('room-rh-summary').textContent,unit:'%',unitLabel:'% RH',decimals:0,min:0,max:100,envelope:true,band:{from:Z.rh.green[0],to:Z.rh.green[1]},series:[{name:'Room',color:'var(--accent)',points:gaugePoints(room,'humidity')}]}));
  }
  function renderLegends() { var html=chosenNodes().map(function(n){return '<span>'+lineSwatch(nodeIndex(n.id))+esc(n.id)+'</span>';}).join('');el('temperature-legend').innerHTML=html;el('utilization-legend').innerHTML=html; }
  function renderNodes() {
    setText('node-summary-caption','All nodes for comparison · '+H.ranges[range].label+' · UTC');
    if(!summary){el('node-summary-body').innerHTML='<tr class="empty-node-row"><td colspan="6">'+(state==='loading'?'Loading node history…':'No node observations available in this state.')+'</td></tr>';return;}
    el('node-summary-body').innerHTML=summary.nodes.map(function(s){var n=response.nodes.find(function(n){return n.id===s.id;}),i=nodeIndex(s.id),selected=nodeId===s.id;return '<tr'+(selected?' class="is-selected"':'')+'><td><span class="node-identity"><span class="table-rank">'+esc(n.rank)+'</span>'+lineSwatch(i,'node-series-line')+'<span><strong>'+esc(n.id)+'</strong><small>'+esc(n.role)+(selected?' · selected':'')+'</small></span></span></td><td data-label="Mean GPU">'+number(s.avgGpuPct,1)+'%</td><td data-label="Peak GPU">'+number(s.maxGpuPct,1)+'%</td><td data-label="Mean temp">'+number(s.avgTempC,1)+' °C</td><td data-label="Max temp">'+number(s.maxTempC,1)+' °C</td><td data-label="Coverage"><span class="coverage-cell"><span class="coverage-track"><i style="width:'+Math.max(0,Math.min(100,s.coveragePct))+'%"></i></span>'+percent(s.coveragePct)+'</span></td></tr>';}).join('');
  }
  function sinceText() { return meta.since ? ' Recording began ' + utc(meta.since, true) + ' UTC; nothing before that exists.' : ''; }
  function renderNotice() {
    var notice=el('state-notice'), collectorError = meta.error && state !== 'error';
    notice.hidden=state==='populated'&&!collectorError;notice.className='state-notice'+(state==='partial'||collectorError?' warning':state==='error'?' error':'');notice.replaceChildren();
    var messages={partial:'Partial coverage · gaps are left blank (the model was down or not answering, or this page was not running). Totals cover observed periods only.'+sinceText(),loading:'Loading history…',empty:'No history recorded in this time window yet. The page records forward from when it was installed.'+sinceText(),error:'The report could not be loaded ('+(meta.error||'no answer')+'). Your time range and node filter are kept.'};
    var msg = messages[state] || ''; if (collectorError) msg = (msg ? msg + ' ' : '') + 'Recording problem: ' + meta.error;
    if(msg){var text=document.createElement('span');text.textContent=msg;notice.appendChild(text);}
    if(state==='error'){var retry=document.createElement('button');retry.className='button secondary-button';retry.textContent='Retry';retry.addEventListener('click',function(){fetchReport(false);});notice.appendChild(retry);}
  }
  function syncTableSeries() {var allowed=['cluster'].concat(chosenNodes().map(function(n){return n.id;}));if(meta.zones&&response&&response.room)allowed.push('room');if(allowed.indexOf(tableSeries)<0)tableSeries='cluster';el('table-series').replaceChildren();allowed.forEach(function(id){el('table-series').appendChild(new Option(id==='cluster'?'Cluster-wide':id==='room'?'Room climate':id,id));});el('table-series').value=tableSeries;}
  function render(quiet) {
    load();
    document.querySelectorAll('[data-range]').forEach(function(button){button.setAttribute('aria-pressed',String(button.dataset.range===range));});el('node-filter').value=nodeId;
    var shown = response && state !== 'loading' && state !== 'error';
    setText('window-label',shown?utc(response.range.start,true)+' — '+utc(response.range.end,true):'—');
    setText('aggregation-label',shown?duration(response.range.bucket_seconds)+' buckets · '+response.cluster.length+' intervals · end exclusive'+(response.range.bucket_seconds>60?' · the last bucket is still filling':''):H.ranges[range].label);
    renderNotice();renderSummary();renderCharts();renderNodes();renderRoom();
    ['open-data','export-csv','data-export'].forEach(function(id){el(id).disabled=!summary;});
    if(!quiet)tablePage=0;syncTableSeries();if(el('data-dialog').open&&summary)renderDataTable();syncURL();
    if(!quiet&&state!=='loading')announce(H.ranges[range].label+' report, '+(nodeId==='all'?'all nodes':nodeId)+', '+state+'.');
  }
  function coverage(stats,span) { return Math.min.apply(null,stats.map(function(s){return s.coverage_s;}))/span*100; }
  function renderDataTable() {
    var cluster=tableSeries==='cluster', isRoom=tableSeries==='room', points=cluster?response.cluster:isRoom?response.room:response.node_series.find(function(s){return s.node_id===tableSeries;}).points;
    var totalPages=Math.max(1,Math.ceil(points.length/pageSize));tablePage=Math.max(0,Math.min(tablePage,totalPages-1));
    var headers=isRoom?['Bucket start · UTC','Mean °F','Min–max °F','Mean RH %','Min–max RH %','Green zone % of time','Coverage*']:cluster?['Bucket start · UTC','Mean tok/s','Min–max tok/s','Generated tokens','Prompt tokens','Completed requests','Coverage*']:['Bucket start · UTC','Mean GPU %','Peak GPU %','Mean temp °C','Max temp °C','Coverage*'];
    var caption=(cluster?'Cluster-wide metrics':isRoom?'Room climate':tableSeries)+' · '+duration(response.range.bucket_seconds)+' buckets. *Coverage is the lowest coverage among the metrics in each row.';
    var html='<caption>'+esc(caption)+'</caption><thead><tr>'+headers.map(function(h){return '<th scope="col">'+esc(h)+'</th>';}).join('')+'</tr></thead><tbody>';
    points.slice(tablePage*pageSize,(tablePage+1)*pageSize).forEach(function(p){var cells=isRoom?[number(p.temp_f.mean,1),number(p.temp_f.min,1)+'–'+number(p.temp_f.max,1),number(p.humidity.mean,0),number(p.humidity.min,0)+'–'+number(p.humidity.max,0),finite(p.temp_green.mean)?number(Math.min(p.temp_green.mean,p.rh_green.mean),1)+'%':'—',percent(coverage([p.temp_f,p.humidity],p.span_s))]:cluster?[number(p.throughput.mean,1),number(p.throughput.min,1)+'–'+number(p.throughput.max,1),number(p.generated_tokens.total),number(p.prompt_tokens.total),number(p.completed_requests.total),percent(coverage([p.throughput,p.generated_tokens,p.prompt_tokens,p.completed_requests],p.span_s))]:[number(p.gpu_pct.mean,1),number(p.gpu_pct.max,1),number(p.temp_c.mean,1),number(p.temp_c.max,1),percent(coverage([p.gpu_pct,p.temp_c],p.span_s))];html+='<tr><th scope="row">'+esc(utc(p.t,true))+'</th>'+cells.map(function(c){return '<td>'+esc(c)+'</td>';}).join('')+'</tr>';});
    html+='</tbody>';el('data-table').innerHTML=html;setText('data-page-status','Page '+(tablePage+1)+' of '+totalPages);setText('data-range-label',H.ranges[range].label+' · '+points.length+' buckets');el('data-prev').disabled=tablePage===0;el('data-next').disabled=tablePage>=totalPages-1;
  }
  var csvColumns=['schema_version','data_mode','timestamp_utc','bucket_seconds','scope','node_id','throughput_mean_tok_s','throughput_min_tok_s','throughput_max_tok_s','throughput_max_at_utc','throughput_coverage_s','generated_tokens','generated_tokens_coverage_s','prompt_tokens','prompt_tokens_coverage_s','completed_requests','completed_requests_coverage_s','gpu_mean_pct','gpu_min_pct','gpu_max_pct','gpu_max_at_utc','gpu_coverage_s','temp_mean_c','temp_min_c','temp_max_c','temp_max_at_utc','temp_coverage_s','room_temp_mean_f','room_temp_min_f','room_temp_max_f','room_temp_max_at_utc','room_temp_coverage_s','room_temp_green_pct','room_rh_mean_pct','room_rh_min_pct','room_rh_max_pct','room_rh_coverage_s','room_rh_green_pct'];
  function csvCell(value) {if(value==null)return '';var text=String(value);if(typeof value==='string'&&/^[=+\-@\t\r]/.test(text))text="'"+text;return /[",\r\n]/.test(text)?'"'+text.replace(/"/g,'""')+'"':text;}
  function getCSV() {
    if(!summary)return '';
    var rows=[csvColumns];
    response.cluster.forEach(function(p){rows.push([response.schema_version,response.mode,p.t,p.span_s,'cluster','',p.throughput.mean,p.throughput.min,p.throughput.max,p.throughput.max_at,p.throughput.coverage_s,p.generated_tokens.total,p.generated_tokens.coverage_s,p.prompt_tokens.total,p.prompt_tokens.coverage_s,p.completed_requests.total,p.completed_requests.coverage_s,null,null,null,null,null,null,null,null,null,null]);});
    chosenNodes().forEach(function(n){response.node_series.find(function(s){return s.node_id===n.id;}).points.forEach(function(p){rows.push([response.schema_version,response.mode,p.t,p.span_s,'node',n.id,null,null,null,null,null,null,null,null,null,null,null,p.gpu_pct.mean,p.gpu_pct.min,p.gpu_pct.max,p.gpu_pct.max_at,p.gpu_pct.coverage_s,p.temp_c.mean,p.temp_c.min,p.temp_c.max,p.temp_c.max_at,p.temp_c.coverage_s]);});});
    if(meta.zones&&response.room)response.room.forEach(function(p){rows.push([response.schema_version,response.mode,p.t,p.span_s,'room',''].concat(new Array(21).fill(null),[p.temp_f.mean,p.temp_f.min,p.temp_f.max,p.temp_f.max_at,p.temp_f.coverage_s,p.temp_green.mean,p.humidity.mean,p.humidity.min,p.humidity.max,p.humidity.coverage_s,p.rh_green.mean]));});
    rows.forEach(function(row){while(row.length<csvColumns.length)row.push(null);});
    return rows.map(function(row){return row.map(csvCell).join(',');}).join('\r\n')+'\r\n';
  }
  function exportCSV() {var csv=getCSV();if(!csv)return '';var url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'})),a=document.createElement('a');a.href=url;a.download='spark-dyno-'+response.mode+'-'+range+'-'+nodeId+'-'+response.range.end.slice(0,10)+'.csv';document.body.appendChild(a);a.click();a.remove();setTimeout(function(){URL.revokeObjectURL(url);},1000);toast('CSV exported · cluster metrics and '+(nodeId==='all'?'all nodes':nodeId)+'.');return csv;}
  function setRange(value) {if(!hasRange(value))throw new TypeError('Unknown report range: '+value);if(value===range&&state!=='error')return;range=value;fetchReport(false);}
  function setNode(value) {if(value!=='all'&&!(response&&response.nodes.some(function(n){return n.id===value;})))throw new TypeError('Unknown node: '+value);nodeId=value;if(response&&state!=='error'&&state!=='loading')state='populated';render();}
  function setTheme(value) {if(themes.indexOf(value)<0)throw new TypeError('Unknown theme: '+value);theme=value;document.documentElement.setAttribute('data-theme',theme);try{localStorage.setItem('dyno-theme',theme);}catch(e){}document.querySelectorAll('input[name=theme]').forEach(function(input){input.checked=input.value===theme;});}
  function getState() {return {range:range,node:nodeId,state:state,theme:theme,summary:summary?JSON.parse(JSON.stringify(summary)):null};}
  function openDialog(id,button) {var dialog=el(id);dialog._opener=button;dialog.showModal();}
  document.querySelectorAll('[data-range]').forEach(function(button){button.addEventListener('click',function(){setRange(button.dataset.range);});});el('node-filter').addEventListener('change',function(){setNode(this.value);});document.querySelectorAll('input[name=theme]').forEach(function(input){input.checked=input.value===theme;input.addEventListener('change',function(){if(input.checked)setTheme(input.value);});});
  el('open-settings').addEventListener('click',function(){openDialog('settings-dialog',this);});el('open-data').addEventListener('click',function(){renderDataTable();openDialog('data-dialog',this);});document.querySelectorAll('[data-close]').forEach(function(button){button.addEventListener('click',function(){el(button.dataset.close).close();});});['settings-dialog','data-dialog'].forEach(function(id){el(id).addEventListener('close',function(){if(this._opener&&this._opener.isConnected)this._opener.focus();});});
  el('export-csv').addEventListener('click',exportCSV);el('data-export').addEventListener('click',exportCSV);
  el('table-series').addEventListener('change',function(){tableSeries=this.value;tablePage=0;renderDataTable();});el('data-prev').addEventListener('click',function(){tablePage--;renderDataTable();});el('data-next').addEventListener('click',function(){tablePage++;renderDataTable();});
  document.addEventListener('visibilitychange',function(){if(!document.hidden&&response&&state!=='loading')fetchReport(true);});
  global.DynoReports=Object.freeze({setRange:setRange,setNode:setNode,setTheme:setTheme,getState:getState,getCSV:getCSV,exportCSV:exportCSV,reload:function(){fetchReport(false);}});
  fetchReport(false);
}(window));

/* Small dependency-free SVG charts. One focus target per chart; nulls split paths. */
(function (global) {
  'use strict';
  var NS = 'http://www.w3.org/2000/svg';
  var months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  function finite(v) { return typeof v === 'number' && Number.isFinite(v); }
  function svgEl(tag, attrs, text) { var el = document.createElementNS(NS, tag); Object.keys(attrs || {}).forEach(function (key) { el.setAttribute(key, attrs[key]); }); if (text != null) el.textContent = text; return el; }
  function node(tag, className, text) { var el = document.createElement(tag); if (className) el.className = className; if (text != null) el.textContent = text; return el; }
  function shortNumber(v) { return Math.abs(v) >= 1000000 ? (v / 1000000).toLocaleString('en-US', {maximumFractionDigits:1}) + 'M' : Math.abs(v) >= 1000 ? (v / 1000).toLocaleString('en-US', {maximumFractionDigits:1}) + 'k' : v.toLocaleString('en-US', {maximumFractionDigits:1}); }
  function utcTime(t) { return new Date(t).toISOString().slice(11,16); }
  function utcDate(t) { var d = new Date(t); return d.getUTCDate() + ' ' + months[d.getUTCMonth()]; }
  function stepFor(v) { var m = Math.pow(10, Math.floor(Math.log10(Math.max(v, .01)))); var n = v / m; return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * m; }
  function segments(points) {
    var result = [], segment = [], previous = null;
    points.forEach(function (p) {
      var valid = finite(p.value);
      if (!valid || (previous && Date.parse(p.t) > Date.parse(previous.t) + previous.span_s * 1000 + 1)) { if (segment.length) result.push(segment); segment = []; }
      if (valid) segment.push(p);
      previous = p;
    });
    if (segment.length) result.push(segment);
    return result;
  }
  function Chart(host, spec) {
    this.host = host; this.spec = spec; this.selected = -1; this.frame = null;
    this.onMove = this.pointer.bind(this); this.onLeave = this.leave.bind(this); this.onKey = this.key.bind(this); this.onFocus = this.focus.bind(this); this.onBlur = this.hide.bind(this);
    host.tabIndex = 0; host.setAttribute('role','group');
    host.addEventListener('pointermove', this.onMove); host.addEventListener('pointerdown', this.onMove); host.addEventListener('pointerleave', this.onLeave); host.addEventListener('keydown', this.onKey); host.addEventListener('focus', this.onFocus); host.addEventListener('blur', this.onBlur);
    this.draw();
    var self = this; this.observer = new ResizeObserver(function () { if (self.frame) cancelAnimationFrame(self.frame); self.frame = requestAnimationFrame(function () { self.draw(); }); }); this.observer.observe(host);
  }
  Chart.prototype.update = function (spec) { this.spec = spec; this.selected = -1; this.draw(); };
  Chart.prototype.draw = function () {
    var self = this, spec = this.spec, host = this.host;
    var width = Math.max(220, host.clientWidth), height = Math.max(150, host.clientHeight), margin = {left:39,right:12,top:22,bottom:29};
    var plotWidth = width - margin.left - margin.right, plotHeight = height - margin.top - margin.bottom;
    var values = []; spec.series.forEach(function (series) { series.points.forEach(function (p) { if (finite(p.value)) values.push(p.value); if (finite(p.min)) values.push(p.min); if (finite(p.max)) values.push(p.max); }); });
    var dataMin = values.length ? Math.min.apply(null, values) : 0, dataMax = values.length ? Math.max.apply(null, values) : 1;
    var min = finite(spec.min) ? spec.min : Math.floor((dataMin - 3) / 10) * 10;
    var step = stepFor((Math.max(dataMax, min + 1) - min) / 4);
    var max = finite(spec.max) ? spec.max : Math.ceil(Math.max(dataMax, min + step) / step) * step;
    if (max <= min) max = min + 1;
    if (finite(spec.max)) step = (max - min) / 4;
    var start = Date.parse(spec.start), end = Date.parse(spec.end);
    var xAt = function (p) { return margin.left + ((Date.parse(p.t) + p.span_s * 500 - start) / (end - start)) * plotWidth; };
    var yAt = function (v) { return margin.top + plotHeight - (v - min) / (max - min) * plotHeight; };
    this.geometry = {width:width,height:height,margin:margin,plotWidth:plotWidth,plotHeight:plotHeight,start:start,end:end,xAt:xAt,yAt:yAt};
    host.replaceChildren(); host.setAttribute('aria-label', spec.title + '. ' + spec.summary + ' Use Left and Right arrows, Home or End to inspect buckets.');
    var svg = svgEl('svg',{viewBox:'0 0 '+width+' '+height,role:'img','aria-label':spec.title + '. ' + spec.summary});
    svg.appendChild(svgEl('title',{},spec.title)); svg.appendChild(svgEl('desc',{},spec.summary + ' Missing observations are not connected. A tabular alternative is available using View data.'));
    var grid = svgEl('g',{'aria-hidden':'true'});
    for (var tick = min; tick <= max + step * .01; tick += step) {
      var y = yAt(tick); grid.appendChild(svgEl('line',{x1:margin.left,y1:y,x2:width-margin.right,y2:y,class:'chart-gridline'}));
      grid.appendChild(svgEl('text',{x:margin.left-8,y:y+3,'text-anchor':'end',class:'chart-axis'},shortNumber(tick)));
    }
    grid.appendChild(svgEl('text',{x:margin.left,y:11,class:'chart-axis'},spec.unitLabel || spec.unit));
    var ticks = width < 420 ? 2 : 4;
    for (var i = 0; i <= ticks; i++) {
      var t = start + (end-start)*i/ticks, x = margin.left + plotWidth*i/ticks;
      var label = end-start >= 6*86400000 ? utcDate(t) : utcTime(t);
      grid.appendChild(svgEl('text',{x:x,y:height-8,'text-anchor':i===0?'start':i===ticks?'end':'middle',class:'chart-axis'},label));
    }
    svg.appendChild(grid);
    if (spec.band && finite(spec.band.from) && finite(spec.band.to)) {  // a zone (the room's green zone) behind the data
      var bandLo = Math.max(min, spec.band.from), bandHi = Math.min(max, spec.band.to);
      if (bandHi > bandLo) {
        var band = svgEl('g',{'aria-hidden':'true'});
        band.appendChild(svgEl('rect',{x:margin.left,y:yAt(bandHi),width:plotWidth,height:yAt(bandLo)-yAt(bandHi),class:'chart-band'}));
        [spec.band.from, spec.band.to].forEach(function (v) { if (v > min && v < max) band.appendChild(svgEl('line',{x1:margin.left,x2:width-margin.right,y1:yAt(v),y2:yAt(v),class:'chart-band-edge'})); });
        svg.appendChild(band);
      }
    }
    spec.series.forEach(function (series) {
      var color = series.color || 'var(--accent)';
      if (spec.kind === 'bar') {
        series.points.forEach(function (p) {
          if (!finite(p.value)) return;
          var bw = Math.max(1, p.span_s*1000/(end-start)*plotWidth - (width < 400 ? 2 : 3));
          svg.appendChild(svgEl('rect',{x:xAt(p)-bw/2,y:yAt(p.value),width:bw,height:Math.max(0,yAt(min)-yAt(p.value)),rx:1,class:'chart-bar',style:'fill:'+color+';fill-opacity:'+(p.coverage < 99.99 ? .42 : .72)}));
        });
        return;
      }
      segments(series.points).forEach(function (segment) {
        if (spec.envelope && segment.every(function (p) { return finite(p.min) && finite(p.max); })) {
          var top = segment.map(function (p) { return xAt(p)+','+yAt(p.max); });
          var bottom = segment.slice().reverse().map(function (p) { return xAt(p)+','+yAt(p.min); });
          svg.appendChild(svgEl('path',{d:'M'+top.join(' L')+' L'+bottom.join(' L')+' Z',class:'chart-envelope'}));
        }
        if (segment.length === 1) svg.appendChild(svgEl('circle',{cx:xAt(segment[0]),cy:yAt(segment[0].value),r:2,fill:color}));
        else {
          var path = svgEl('path',{d:segment.map(function (p,index) { return (index?'L':'M')+xAt(p)+','+yAt(p.value); }).join(' '),class:'chart-line',stroke:color});
          if (series.dash) path.setAttribute('stroke-dasharray',series.dash); svg.appendChild(path);
        }
      });
    });
    this.cursor = svgEl('g',{'aria-hidden':'true',visibility:'hidden'}); svg.appendChild(this.cursor); host.appendChild(svg);
    this.tooltip = node('div','chart-tooltip'); this.tooltip.hidden = true; this.tooltip.setAttribute('aria-hidden','true'); host.appendChild(this.tooltip);
    this.live = node('div','sr-only'); this.live.setAttribute('aria-live','polite'); this.live.setAttribute('aria-atomic','true'); host.appendChild(this.live);
    if (document.activeElement === host) this.inspect(this.selected >= 0 ? this.selected : Math.max(0,spec.series[0].points.length-1),false);
  };
  Chart.prototype.inspect = function (index, announce) {
    var spec = this.spec, points = spec.series[0].points, g = this.geometry;
    if (!points.length) return;
    index = Math.max(0,Math.min(points.length-1,index)); this.selected = index;
    var p = points[index], x = g.xAt(p), self = this;
    this.cursor.replaceChildren(); this.cursor.setAttribute('visibility','visible');
    this.cursor.appendChild(svgEl('line',{x1:x,y1:g.margin.top,x2:x,y2:g.height-g.margin.bottom,class:'chart-cursor'}));
    this.tooltip.replaceChildren();
    var intervalEnd = new Date(Date.parse(p.t)+p.span_s*1000).toISOString();
    var crossesDate = new Date(p.t).toISOString().slice(0,10) !== intervalEnd.slice(0,10);
    var timeLabel = utcDate(p.t)+' · '+utcTime(p.t)+(crossesDate?' → '+utcDate(intervalEnd)+' · ':'–')+utcTime(intervalEnd)+' UTC';
    this.tooltip.appendChild(node('div','tooltip-time',timeLabel)); var spoken = [timeLabel];
    spec.series.forEach(function (series) {
      var point = series.points[index]; if (!point) return;
      var value = finite(point.value) ? point.value.toLocaleString('en-US',{minimumFractionDigits:spec.decimals||0,maximumFractionDigits:spec.decimals||0})+' '+spec.unit : 'Unavailable';
      if (finite(point.value)) self.cursor.appendChild(svgEl('circle',{cx:x,cy:g.yAt(point.value),r:3.5,fill:series.color||'var(--accent)',class:'chart-dot'}));
      var row = node('div','tooltip-row'); var label = node('span','',series.name); label.style.color=series.color||'var(--accent)'; row.appendChild(label); row.appendChild(node('strong','',value)); self.tooltip.appendChild(row);
      var details = [];
      if (finite(point.min) && finite(point.max)) details.push(point.min.toFixed(1)+'–'+point.max.toFixed(1)+' '+spec.unit+' observed');
      details.push((finite(point.coverage)?point.coverage.toFixed(1):'0')+'% coverage');
      self.tooltip.appendChild(node('div','tooltip-sub',details.join(' · '))); spoken.push(series.name+': '+value+', '+details.join(', '));
    });
    this.tooltip.hidden = false;
    this.tooltip.style.left = Math.max(4,Math.min(x+12,g.width-this.tooltip.offsetWidth-4))+'px'; this.tooltip.style.top = '7px';
    if (announce) this.live.textContent = spoken.join('. ');
  };
  Chart.prototype.pointer = function (event) {
    var g = this.geometry, rect = this.host.getBoundingClientRect(), points = this.spec.series[0].points;
    if (!points.length) return;
    var time = g.start + (event.clientX-rect.left-g.margin.left)/g.plotWidth*(g.end-g.start), nearest=0, distance=Infinity;
    points.forEach(function (p,i) { var d = Math.abs(Date.parse(p.t)+p.span_s*500-time); if(d<distance){distance=d;nearest=i;} });
    this.inspect(nearest,false);
  };
  Chart.prototype.leave = function () { if (document.activeElement !== this.host) this.hide(); };
  Chart.prototype.hide = function () { if(this.tooltip)this.tooltip.hidden=true; if(this.cursor)this.cursor.setAttribute('visibility','hidden'); };
  Chart.prototype.focus = function () { this.inspect(this.selected < 0 ? this.spec.series[0].points.length-1 : this.selected,true); };
  Chart.prototype.key = function (event) {
    var next = this.selected < 0 ? 0 : this.selected, count = this.spec.series[0].points.length;
    if(event.key==='ArrowLeft')next--;else if(event.key==='ArrowRight')next++;else if(event.key==='Home')next=0;else if(event.key==='End')next=count-1;else if(event.key==='Escape'){this.hide();return;}else return;
    event.preventDefault();this.inspect(next,true);
  };
  Chart.prototype.destroy = function () { this.observer.disconnect(); if(this.frame)cancelAnimationFrame(this.frame); this.host.removeEventListener('pointermove',this.onMove); this.host.removeEventListener('pointerdown',this.onMove); this.host.removeEventListener('pointerleave',this.onLeave); this.host.removeEventListener('keydown',this.onKey); this.host.removeEventListener('focus',this.onFocus); this.host.removeEventListener('blur',this.onBlur); this.host.removeAttribute('tabindex'); this.host.removeAttribute('role'); this.host.removeAttribute('aria-label'); this.host.replaceChildren(); };
  global.DynoCharts = Object.freeze({create:function(host,spec){return new Chart(host,spec);},segments:segments});
}(window));

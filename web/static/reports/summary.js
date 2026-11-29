/*
 * Reports summary arithmetic (from the Reports v1.1 packet's history fixture, without its synthetic data): the range
 * table and summarize(response, nodeId), which turns a /api/reports response into the KPIs and the node table.
 * Coverage-weighted means, observed extrema, null = unavailable, zero = a measured zero.
 */
(function (root) {
  'use strict';
  var ranges = Object.freeze({
    '1h': Object.freeze({key: '1h', label: '1 hour', seconds: 3600, bucket_seconds: 60}),
    '6h': Object.freeze({key: '6h', label: '6 hours', seconds: 21600, bucket_seconds: 60}),
    '24h': Object.freeze({key: '24h', label: '24 hours', seconds: 86400, bucket_seconds: 300}),
    '7d': Object.freeze({key: '7d', label: '7 days', seconds: 604800, bucket_seconds: 1800}),
    '30d': Object.freeze({key: '30d', label: '30 days', seconds: 2592000, bucket_seconds: 7200})
  });
  function gaugeSummary(points, field) {
    var result = {weighted: 0, coverage_s: 0, mean: null, min: null, max: null, max_at: null};
    points.forEach(function (point) {
      var value = point[field];
      if (!value || value.mean === null || value.coverage_s <= 0) return;
      result.weighted += value.mean * value.coverage_s; result.coverage_s += value.coverage_s;
      if (result.min === null || value.min < result.min) result.min = value.min;
      if (result.max === null || value.max > result.max || (value.max === result.max && earlierKnown(value.max_at, result.max_at))) {
        result.max = value.max; result.max_at = value.max_at;
      }
    });
    result.mean = result.coverage_s ? result.weighted / result.coverage_s : null;
    return result;
  }
  function earlierKnown(candidate, current) {
    return candidate !== null && (current === null || Date.parse(candidate) < Date.parse(current));
  }
  function countSummary(points, field) {
    var result = {total: null, coverage_s: 0};
    points.forEach(function (point) {
      var value = point[field];
      if (value && value.total !== null && value.coverage_s > 0) {
        result.total = (result.total === null ? 0 : result.total) + value.total;
        if (!Number.isSafeInteger(result.total)) throw new RangeError('History count exceeds safe integer precision: ' + field);
        result.coverage_s += value.coverage_s;
      }
    });
    return result;
  }
  function percentage(covered, possible) { return possible > 0 ? Math.min(100, Math.max(0, covered / possible * 100)) : 0; }
  function summarize(response, nodeId) {
    nodeId = nodeId || 'all';
    if (nodeId !== 'all' && !response.nodes.some(function (node) { return node.id === nodeId; })) throw new RangeError('Unknown node: ' + nodeId);
    var totalSeconds = Math.max(0, (Date.parse(response.range.end) - Date.parse(response.range.start)) / 1000);
    var generated = countSummary(response.cluster, 'generated_tokens');
    var prompt = countSummary(response.cluster, 'prompt_tokens');
    var requests = countSummary(response.cluster, 'completed_requests');
    var throughput = gaugeSummary(response.cluster, 'throughput');
    var gpuWeighted = 0, gpuCoverage = 0, tempCoverage = 0, selectedCount = 0;
    var maxTemp = null, maxTempNode = null, maxTempAt = null;
    var table = response.nodes.map(function (node) {
      var series = response.node_series.find(function (s) { return s.node_id === node.id; });
      var points = series ? series.points : [];
      var gpu = gaugeSummary(points, 'gpu_pct'), temp = gaugeSummary(points, 'temp_c');
      if (nodeId === 'all' || nodeId === node.id) {
        selectedCount++; gpuWeighted += gpu.weighted; gpuCoverage += gpu.coverage_s; tempCoverage += temp.coverage_s;
        if (temp.max !== null && (maxTemp === null || temp.max > maxTemp || (temp.max === maxTemp && earlierKnown(temp.max_at, maxTempAt)))) {
          maxTemp = temp.max; maxTempNode = node.id; maxTempAt = temp.max_at;
        }
      }
      return {id: node.id, avgGpuPct: gpu.mean, maxGpuPct: gpu.max, avgTempC: temp.mean, maxTempC: temp.max,
        coveragePct: Math.min(percentage(gpu.coverage_s, totalSeconds), percentage(temp.coverage_s, totalSeconds))};
    });
    var coverage = {throughput: percentage(throughput.coverage_s, totalSeconds),
      generatedTokens: percentage(generated.coverage_s, totalSeconds), promptTokens: percentage(prompt.coverage_s, totalSeconds),
      completedRequests: percentage(requests.coverage_s, totalSeconds),
      gpuPct: percentage(gpuCoverage, totalSeconds * selectedCount), tempC: percentage(tempCoverage, totalSeconds * selectedCount)};
    var leastCoverage = Math.min.apply(Math, Object.keys(coverage).map(function (key) { return coverage[key]; }));
    return {generatedTokens: generated.total, promptTokens: prompt.total, completedRequests: requests.total,
      avgThroughput: throughput.mean, peakThroughput: throughput.max,
      avgGpuPct: gpuCoverage ? gpuWeighted / gpuCoverage : null, maxTempC: maxTemp, maxTempNodeId: maxTempNode, maxTempAt: maxTempAt,
      coverage: coverage, missingSeconds: totalSeconds * (1 - leastCoverage / 100), totalSeconds: totalSeconds, nodes: table};
  }
  root.DynoSummary = Object.freeze({summarize: summarize, ranges: ranges, gaugeSummary: gaugeSummary, percentage: percentage});
}(window));

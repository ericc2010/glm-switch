"""Reports history for glm-switch-web: one-minute aggregates kept for 31 days in SQLite (stdlib only).

The page's own samplers feed it, so collection runs in the server whether or not a browser is open, and there is one
writer. Nothing here talks to the model or the Sparks; it only aggregates what the samplers already read.

Cluster (from /health, once a second):
  generated_tokens, prompt_tokens, completed_requests   exact increments of completion_tokens_total, prompt_tokens_total
      and requests_total between consecutive readings at most GAP_S apart. Same accounting as the all-time totals: a
      dip in completion_tokens_total (a cancelled reply) adds nothing; requests_total going down is a restart and starts
      a new baseline. Across a gap (the server down, /health not answering, this page restarting) nothing is credited:
      the gap stays a gap, it is never spread over the minutes it spans.
  throughput   the page's tokens/s (a 4 s rolling mean of generated tokens), one sample a second, weighted by the
      seconds between readings; min/max are of those samples.
Each node (from the slow sampler's nvidia-smi reading, about every 20 s while the model is up, every ~5 s otherwise):
  gpu_pct, temp_c   each reading stands for the time until the next one, at most NODE_HOLD_S. Held time that runs into
      the next minute counts there too (so a healthy node shows full coverage), but with an unknown max_at, because
      the reading was not taken in that minute.

Room (from the room sensor, every ~10 s, when ROOM_URL is set):
  temp_f, humidity   held like a node reading, at most ROOM_HOLD_S. temp_green, rh_green: 100 while the reading is in
      that moment's green zone, 0 outside it, so a bucket's mean is the percent of observed time in the green zone.

Table minute(t, scope, metric): t = minute start (unix s), scope = "cluster" or a node id. Gauges keep wsum (value x
seconds), cov (seconds), mn, mx, mx_at; counts keep total and cov. Rows exist only for minutes with an observation.
"""
import math
import os
import sqlite3
import threading
import time
from datetime import datetime, timezone

SCHEMA_VERSION = "1.0"
RANGES = {  # key: (label, seconds, bucket seconds); at most 480 buckets each
    "1h": ("1 hour", 3600, 60), "6h": ("6 hours", 21600, 60), "24h": ("24 hours", 86400, 300),
    "7d": ("7 days", 604800, 1800), "30d": ("30 days", 2592000, 7200)}
RETAIN_S = 31 * 86400
GAP_S = 2.5  # consecutive /health readings further apart than this: the seconds between them are not covered
NODE_HOLD_S = 30  # a node reading stands for at most this long (the reading comes about every 20 s)
FLUSH_AFTER_S = NODE_HOLD_S + 15  # a minute is written once nothing can still be added to it
ROOM_HOLD_S = 30  # a room reading stands for at most this long (it comes about every 10 s)
ROOM_METRICS = ("temp_f", "humidity", "temp_green", "rh_green")
GAUGES = ("throughput", "gpu_pct", "temp_c") + ROOM_METRICS
COUNTS = ("generated_tokens", "prompt_tokens", "completed_requests")


def iso(t):
    return None if t is None else datetime.fromtimestamp(t, timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def num(v):
    """A float from an nvidia-smi field, None for '[N/A]', '' or anything not finite."""
    try:
        f = float(v)
        return f if math.isfinite(f) else None
    except (TypeError, ValueError):
        return None


class History:
    def __init__(self, path, nodes):
        """nodes: [(id, role)] in rank order, the head first."""
        self.path = path
        self.nodes = [{"id": n, "rank": i, "role": "Head" if i == 0 else "Worker"} for i, (n, _r) in enumerate(nodes)][:3]
        self.lock = threading.Lock()
        self.acc = {}  # (minute, scope, metric) -> dict, not yet written
        self.last = None  # (t, requests, prompt, completion) of the previous valid /health reading
        self.pending = {}  # node id -> (t, gpu, temp): the latest reading, credited when the next arrives
        self.room_pending = None  # (t, {metric: value}): the latest room reading, credited when the next arrives
        self.error = None
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with self._db() as db:
            db.execute("PRAGMA journal_mode=WAL")
            db.execute("CREATE TABLE IF NOT EXISTS minute (t INTEGER NOT NULL, scope TEXT NOT NULL, metric TEXT NOT NULL,"
                       " wsum REAL, cov REAL NOT NULL, mn REAL, mx REAL, mx_at REAL, total INTEGER,"
                       " PRIMARY KEY (t, scope, metric)) WITHOUT ROWID")

    def _db(self):
        db = sqlite3.connect(self.path, timeout=10)
        db.execute("PRAGMA busy_timeout=10000")
        return db

    # ---- collection (called by the samplers; never raises into them) ----
    def _gauge(self, minute, scope, metric, value, seconds, at):
        a = self.acc.setdefault((minute, scope, metric), {"wsum": 0.0, "cov": 0.0, "mn": None, "mx": None, "mx_at": None})
        a["wsum"] += value * seconds
        a["cov"] += seconds
        if a["mn"] is None or value < a["mn"]:
            a["mn"] = value
        if a["mx"] is None or value > a["mx"] or (value == a["mx"] and at is not None and (a["mx_at"] is None or at < a["mx_at"])):
            a["mx"], a["mx_at"] = value, at

    def _count(self, minute, metric, n, seconds):
        a = self.acc.setdefault((minute, "cluster", metric), {"total": 0, "cov": 0.0})
        a["total"] += n
        a["cov"] += seconds

    def cluster_sample(self, now, h, tps):
        """One /health reading (h None or not ok: the server did not answer)."""
        try:
            with self.lock:
                if not (h and h.get("ok")):
                    self.last = None
                    return
                cur = (now, int(h.get("requests_total") or 0), int(h.get("prompt_tokens_total") or 0),
                       int(h.get("completion_tokens_total") or 0))
                prev, self.last = self.last, cur
                if prev is None or not 0 < now - prev[0] <= GAP_S or cur[1] < prev[1]:
                    return  # first reading, a gap, or a restart: a new baseline, nothing credited
                dt, minute = now - prev[0], int(now // 60) * 60
                self._count(minute, "completed_requests", cur[1] - prev[1], dt)
                self._count(minute, "prompt_tokens", max(0, cur[2] - prev[2]), dt)
                self._count(minute, "generated_tokens", max(0, cur[3] - prev[3]), dt)
                self._gauge(minute, "cluster", "throughput", max(0.0, float(tps)), dt, now)
        except Exception as e:
            self.error = "history: %s" % e

    def _credit(self, node, until):
        p = self.pending.pop(node, None)
        if not p:
            return
        t0, gpu, temp = p
        t1 = min(until, t0 + NODE_HOLD_S)
        t, first = t0, True
        while t < t1:  # split the held span at minute boundaries
            m = int(t // 60) * 60
            seg = min(t1, m + 60) - t
            for metric, v in (("gpu_pct", gpu), ("temp_c", temp)):
                if v is not None:
                    self._gauge(m, node, metric, v, seg, t0 if first else None)
            t, first = m + 60, False

    def _credit_room(self, until):
        p, self.room_pending = self.room_pending, None
        if not p:
            return
        t0, vals = p
        t1 = min(until, t0 + ROOM_HOLD_S)
        t, first = t0, True
        while t < t1:
            m = int(t // 60) * 60
            seg = min(t1, m + 60) - t
            for metric, v in vals.items():
                self._gauge(m, "room", metric, v, seg, t0 if first else None)
            t, first = m + 60, False

    def room_sample(self, now, temp_f, humidity, temp_green, rh_green):
        """One good room reading; the greens are booleans for the zones in force when it was read."""
        try:
            with self.lock:
                self._credit_room(now)
                self.room_pending = (now, {"temp_f": float(temp_f), "humidity": float(humidity),
                                           "temp_green": 100.0 if temp_green else 0.0, "rh_green": 100.0 if rh_green else 0.0})
        except Exception as e:
            self.error = "history: %s" % e

    def node_sample(self, now, infos):
        """The slow sampler's node_info list (one dict per node, in NODES order)."""
        try:
            with self.lock:
                for info in infos:
                    n = info.get("name")
                    if n not in (x["id"] for x in self.nodes):
                        continue
                    self._credit(n, now)
                    gpu, temp = (num(info.get("gpu_pct")), num(info.get("temp_c"))) if info.get("reachable") else (None, None)
                    if gpu is not None and not 0 <= gpu <= 100:
                        gpu = None
                    if gpu is not None or temp is not None:
                        self.pending[n] = (now, gpu, temp)
        except Exception as e:
            self.error = "history: %s" % e

    # ---- storage ----
    def flush(self, now=None, everything=False):
        """Write the minutes nothing more can be added to (or all, with everything) and drop old rows."""
        now = time.time() if now is None else now
        with self.lock:
            if everything:
                for n in list(self.pending):
                    self._credit(n, now)
                self._credit_room(now)
            keys = [k for k in self.acc if everything or k[0] + 60 + FLUSH_AFTER_S <= now]
            rows = [(k, self.acc.pop(k)) for k in keys]
        if not rows:
            return 0
        sql = ("INSERT INTO minute (t, scope, metric, wsum, cov, mn, mx, mx_at, total) VALUES (?,?,?,?,?,?,?,?,?) "
               "ON CONFLICT (t, scope, metric) DO UPDATE SET wsum = coalesce(wsum, 0) + coalesce(excluded.wsum, 0),"
               " cov = cov + excluded.cov, total = CASE WHEN excluded.total IS NULL THEN total ELSE coalesce(total, 0) + excluded.total END,"
               " mn = coalesce(min(mn, excluded.mn), mn, excluded.mn),"
               " mx_at = CASE WHEN mx IS NULL OR excluded.mx > mx THEN excluded.mx_at ELSE mx_at END,"
               " mx = CASE WHEN mx IS NULL OR excluded.mx > mx THEN excluded.mx ELSE mx END")
        try:
            with self._db() as db:
                db.executemany(sql, [(k[0], k[1], k[2], a.get("wsum"), a["cov"], a.get("mn"), a.get("mx"), a.get("mx_at"),
                                      a.get("total")) for k, a in rows if a["cov"] > 0])
                db.execute("DELETE FROM minute WHERE t < ?", (int(now) - RETAIN_S,))
            self.error = None
        except sqlite3.Error as e:  # keep them for the next try rather than lose them
            with self.lock:
                for k, a in rows:
                    self.acc.setdefault(k, a)
            self.error = "history: cannot write %s: %s" % (self.path, e)
        return len(rows)

    def run_flusher(self):
        while True:
            time.sleep(20)
            self.flush()

    # ---- the Reports API ----
    def report(self, key, now=None):
        if key not in RANGES:
            raise KeyError(key)
        label, seconds, bucket = RANGES[key]
        now = time.time() if now is None else now
        # ends at the current minute's start; with buckets wider than a minute the last one is still filling
        end = math.ceil(int(now // 60) * 60 / bucket) * bucket
        start = end - seconds
        n = seconds // bucket
        agg = {}  # (bucket index, scope, metric) -> dict
        q = ("SELECT (t - ?) / ?, scope, metric, sum(wsum), sum(cov), min(mn), sum(total) FROM minute "
             "WHERE t >= ? AND t < ? GROUP BY 1, 2, 3")
        # with max() as the only aggregate, SQLite takes the bare mx_at from the row that holds the maximum
        qmax = "SELECT (t - ?) / ?, scope, metric, max(mx), mx_at FROM minute WHERE t >= ? AND t < ? AND mx IS NOT NULL GROUP BY 1, 2, 3"
        with self._db() as db:
            for i, scope, metric, wsum, cov, mn, total in db.execute(q, (start, bucket, start, end)):
                agg[(i, scope, metric)] = {"wsum": wsum, "cov": cov, "mn": mn, "mx": None, "mx_at": None, "total": total}
            for i, scope, metric, mx, mx_at in db.execute(qmax, (start, bucket, start, end)):
                agg[(i, scope, metric)].update(mx=mx, mx_at=mx_at)
        with self.lock:  # minutes not written yet
            mem = [(k, dict(a)) for k, a in self.acc.items() if start <= k[0] < end]
        for (t, scope, metric), a in mem:
            k = ((t - start) // bucket, scope, metric)
            b = agg.get(k)
            if b is None:
                agg[k] = a
                continue
            b["cov"] += a["cov"]
            if metric in COUNTS:
                b["total"] = (b.get("total") or 0) + a["total"]
            else:
                b["wsum"] = (b.get("wsum") or 0) + a["wsum"]
                if a["mn"] is not None and (b["mn"] is None or a["mn"] < b["mn"]):
                    b["mn"] = a["mn"]
                if a["mx"] is not None and (b["mx"] is None or a["mx"] > b["mx"]):
                    b["mx"], b["mx_at"] = a["mx"], a["mx_at"]

        def gauge(i, scope, metric):
            a, lo = agg.get((i, scope, metric)), start + i * bucket
            if not a or not a["cov"] or a["mx"] is None:
                return {"mean": None, "min": None, "max": None, "coverage_s": 0, "max_at": None}
            mean = a["wsum"] / a["cov"]
            mn, mx = round(a["mn"], 2), round(a["mx"], 2)
            at = a["mx_at"] if a["mx_at"] is not None and lo <= a["mx_at"] < lo + bucket else None
            return {"mean": round(min(max(mean, a["mn"]), a["mx"]), 2), "min": mn, "max": mx,
                    "coverage_s": min(bucket, round(a["cov"])), "max_at": iso(at)}

        def count(i, metric):
            a = agg.get((i, "cluster", metric))
            if not a or not a["cov"] or a.get("total") is None:
                return {"total": None, "coverage_s": 0}
            return {"total": int(a["total"]), "coverage_s": min(bucket, max(1, round(a["cov"])))}

        cluster = [{"t": iso(start + i * bucket), "span_s": bucket, "throughput": gauge(i, "cluster", "throughput"),
                    **{m: count(i, m) for m in COUNTS}} for i in range(n)]
        series = [{"node_id": nd["id"], "points": [{"t": iso(start + i * bucket), "span_s": bucket,
                                                    "gpu_pct": gauge(i, nd["id"], "gpu_pct"),
                                                    "temp_c": gauge(i, nd["id"], "temp_c")} for i in range(n)]}
                  for nd in self.nodes]
        room = [{"t": iso(start + i * bucket), "span_s": bucket, **{m: gauge(i, "room", m) for m in ROOM_METRICS}} for i in range(n)]
        return {"schema_version": SCHEMA_VERSION, "mode": "historical",
                "range": {"key": key, "start": iso(start), "end": iso(end), "bucket_seconds": bucket, "time_zone": "UTC"},
                "collection": {"interval_seconds": 1},
                "nodes": self.nodes, "cluster": cluster, "node_series": series, "room": room}

    def first_minute(self):
        """When collection began (the oldest kept minute), for the page's empty-state text."""
        try:
            with self._db() as db:
                t = db.execute("SELECT min(t) FROM minute").fetchone()[0]
            return iso(t)
        except sqlite3.Error:
            return None

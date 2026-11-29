"""Tests for web/history.py. Run from the repo root: python3 -m unittest discover -s tests"""
import os
import sys
import tempfile
import unittest
from datetime import datetime

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "web"))
import history  # noqa: E402

T0 = 1_800_000_000 - 1_800_000_000 % 7200  # a 2-hour boundary, so every range's buckets line up with it
NODES = [("spark-a", "head"), ("spark-b", "rank 1"), ("spark-c", "rank 2")]


def ts(s):
    return datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()


def health(req, prompt, comp):
    return {"ok": True, "requests_total": req, "prompt_tokens_total": prompt, "completion_tokens_total": comp}


class HistoryTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.h = history.History(os.path.join(self.dir.name, "h.sqlite3"), NODES)

    def tearDown(self):
        self.dir.cleanup()

    def feed(self, start, seconds, req_per_s=0, prompt_per_s=0, comp_per_s=0, base=(0, 0, 0), tps=None):
        r, p, c = base
        for i in range(seconds + 1):
            self.h.cluster_sample(start + i, health(r + i * req_per_s, p + i * prompt_per_s, c + i * comp_per_s),
                                  comp_per_s if tps is None else tps)
        return r + seconds * req_per_s, p + seconds * prompt_per_s, c + seconds * comp_per_s

    def check_invariants(self, rep):
        """The contract's semantic rules (docs/03 of the Reports packet)."""
        rng = rep["range"]
        start, end, b = ts(rng["start"]), ts(rng["end"]), rng["bucket_seconds"]
        label, seconds, bucket = history.RANGES[rng["key"]]
        self.assertEqual((end - start, b), (seconds, bucket))
        self.assertLessEqual(len(rep["cluster"]), 480)
        grid = [p["t"] for p in rep["cluster"]]
        self.assertEqual(grid, [history.iso(start + i * b) for i in range(int(seconds // b))])
        self.assertEqual([s["node_id"] for s in rep["node_series"]], [n["id"] for n in rep["nodes"]])
        points = [(p, ("throughput",), history.COUNTS) for p in rep["cluster"]]
        points += [(p, ("gpu_pct", "temp_c"), ()) for s in rep["node_series"] for p in s["points"]]
        points += [(p, history.ROOM_METRICS, ()) for p in rep.get("room", [])]
        for s in rep["node_series"]:
            self.assertEqual([p["t"] for p in s["points"]], grid)
        for p, gauges, counts in points:
            lo = ts(p["t"])
            for g in gauges:
                st = p[g]
                self.assertTrue(0 <= st["coverage_s"] <= p["span_s"])
                if st["coverage_s"] == 0:
                    self.assertEqual(st, {"mean": None, "min": None, "max": None, "coverage_s": 0, "max_at": None})
                else:
                    self.assertTrue(st["min"] <= st["mean"] <= st["max"], st)
                    if st["max_at"] is not None:
                        self.assertTrue(lo <= ts(st["max_at"]) < lo + p["span_s"])
            for c in counts:
                st = p[c]
                self.assertTrue(0 <= st["coverage_s"] <= p["span_s"])
                if st["coverage_s"] == 0:
                    self.assertIsNone(st["total"])
                else:
                    self.assertIsInstance(st["total"], int)
                    self.assertGreaterEqual(st["total"], 0)

    def total(self, rep, metric):
        return sum(p[metric]["total"] or 0 for p in rep["cluster"])

    def test_counts_are_exact_and_flush_merges(self):
        self.feed(T0, 600, req_per_s=1, prompt_per_s=1000, comp_per_s=50)
        mid = self.h.report("1h", now=T0 + 660)  # half in memory, half written
        self.h.flush(now=T0 + 700)
        rep = self.h.report("1h", now=T0 + 660)
        for r in (mid, rep):
            self.check_invariants(r)
            self.assertEqual(self.total(r, "generated_tokens"), 600 * 50)
            self.assertEqual(self.total(r, "prompt_tokens"), 600 * 1000)
            self.assertEqual(self.total(r, "completed_requests"), 600)
        full = [p for p in rep["cluster"] if p["generated_tokens"]["coverage_s"] == 60]
        self.assertEqual(len(full), 9)  # the first reading (T0) is only a baseline: minute 0 has 59 covered seconds
        self.assertEqual(full[0]["throughput"]["mean"], 50.0)

    def test_restart_and_gap_credit_nothing(self):
        base = self.feed(T0, 100, req_per_s=1, comp_per_s=10)
        # a 30 s gap (no answers), then the server answers again with its counters where they were plus 300 tokens
        self.h.cluster_sample(T0 + 115, None, 0)
        base = (base[0], base[1], base[2] + 300)
        self.feed(T0 + 131, 50, req_per_s=1, comp_per_s=10, base=base)
        # a restart: counters start over at small values
        self.feed(T0 + 182, 20, req_per_s=1, comp_per_s=10, base=(2, 0, 40))
        rep = self.h.report("1h", now=T0 + 300)
        self.check_invariants(rep)
        self.assertEqual(self.total(rep, "generated_tokens"), (100 + 50 + 20) * 10)  # not the 300, not the 40
        self.assertEqual(self.total(rep, "completed_requests"), 170)
        cov = sum(p["generated_tokens"]["coverage_s"] for p in rep["cluster"])
        self.assertAlmostEqual(cov, 170, delta=3)

    def test_cancel_dip_adds_nothing(self):
        self.h.cluster_sample(T0, health(1, 10, 500), 0)
        self.h.cluster_sample(T0 + 1, health(1, 10, 480), 0)  # a cancelled reply's tokens leave the counter
        self.h.cluster_sample(T0 + 2, health(2, 20, 490), 10)
        rep = self.h.report("1h", now=T0 + 60)
        self.assertEqual(self.total(rep, "generated_tokens"), 10)

    def test_zero_is_data_and_missing_is_null(self):
        self.feed(T0, 120)  # served, idle
        rep = self.h.report("1h", now=T0 + 600)
        self.check_invariants(rep)
        i = next(i for i, p in enumerate(rep["cluster"]) if p["t"] == history.iso(T0))
        self.assertEqual(rep["cluster"][i]["generated_tokens"]["total"], 0)
        self.assertEqual(rep["cluster"][i]["throughput"]["mean"], 0.0)
        self.assertIsNone(rep["cluster"][i + 5]["generated_tokens"]["total"])

    def test_node_hold_splits_at_minute_and_caps(self):
        node = lambda g, t: [{"name": "spark-a", "reachable": True, "gpu_pct": str(g), "temp_c": str(t)},
                             {"name": "spark-b", "reachable": False}, {"name": "spark-c", "reachable": True,
                                                                       "gpu_pct": "[N/A]", "temp_c": "50"}]
        self.h.node_sample(T0 + 50, node(80, 60))  # held 20 s: 10 s in minute 0, 10 s in minute 1
        self.h.node_sample(T0 + 70, node(20, 50))  # held until the cap (30 s): 70..100
        self.h.flush(now=T0 + 1000, everything=True)
        rep = self.h.report("1h", now=T0 + 120)
        self.check_invariants(rep)
        a = rep["node_series"][0]["points"]
        i = next(i for i, p in enumerate(a) if p["t"] == history.iso(T0))
        self.assertEqual(a[i]["gpu_pct"]["coverage_s"], 10)
        self.assertEqual(a[i]["gpu_pct"]["max_at"], history.iso(T0 + 50))
        m1 = a[i + 1]["gpu_pct"]
        self.assertEqual(m1["coverage_s"], 40)  # 10 s carried + 30 s held
        self.assertAlmostEqual(m1["mean"], (80 * 10 + 20 * 30) / 40, places=2)
        self.assertEqual((m1["max"], m1["max_at"]), (80, None))  # carried: the reading was not taken in this minute
        self.assertEqual(rep["node_series"][1]["points"][i]["gpu_pct"]["coverage_s"], 0)  # unreachable
        c = rep["node_series"][2]["points"]
        self.assertIsNone(c[i]["gpu_pct"]["mean"])
        self.assertEqual(c[i]["temp_c"]["mean"], 50)

    def test_rollups_agree_across_ranges(self):
        self.feed(T0, 3 * 3600, req_per_s=1, comp_per_s=7, tps=None)
        self.h.flush(now=T0 + 4 * 3600)
        now = T0 + 3 * 3600 + 60  # the minute holding the last reading has ended
        totals = {}
        for key in history.RANGES:
            rep = self.h.report(key, now=now)
            self.check_invariants(rep)
            totals[key] = self.total(rep, "generated_tokens")
        self.assertEqual({totals[k] for k in ("6h", "24h", "7d", "30d")}, {3 * 3600 * 7})
        self.assertEqual(totals["1h"], (59 * 60 + 1) * 7)  # [now - 60 min, now): the feed's last hour and one second

    def test_room_readings_and_time_in_green(self):
        # readings 10 s apart from T0+0 to T0+110; the last one is held to the 30 s cap at flush
        for i in range(12):
            green = i < 9  # the last three readings (T0+90..110) are outside the green zone
            self.h.room_sample(T0 + i * 10, 74.0 if green else 82.0, 40.0, green, True)
        self.h.room_sample(T0 + 300, 73.0, 41.0, True, True)  # after a 190 s gap: the gap stays uncovered
        self.h.flush(now=T0 + 1000, everything=True)
        rep = self.h.report("1h", now=T0 + 600)
        self.check_invariants(rep)
        i = next(i for i, p in enumerate(rep["room"]) if p["t"] == history.iso(T0))
        m0, m1 = rep["room"][i], rep["room"][i + 1]
        self.assertEqual(m0["temp_f"]["coverage_s"], 60)
        self.assertEqual(m0["temp_green"]["mean"], 100)
        self.assertEqual(m1["temp_f"]["coverage_s"], 60)  # 60..90 green, 90..120 out
        self.assertEqual((m1["temp_f"]["min"], m1["temp_f"]["max"]), (74.0, 82.0))
        self.assertAlmostEqual(m1["temp_green"]["mean"], 30 / 60 * 100, places=1)
        m2 = rep["room"][i + 2]
        self.assertEqual((m2["temp_f"]["coverage_s"], m2["temp_green"]["mean"]), (20, 0))  # the T0+110 reading held to the 30 s cap
        self.assertEqual(rep["room"][i + 3]["temp_f"]["coverage_s"], 0)  # the gap stays a gap
        self.assertEqual(rep["room"][i + 5]["humidity"]["mean"], 41.0)
        self.assertEqual([p["t"] for p in rep["room"]], [p["t"] for p in rep["cluster"]])

    def test_retention_and_bad_range(self):
        self.feed(T0, 10, comp_per_s=1)
        self.h.flush(now=T0 + history.RETAIN_S + 3600)
        self.assertIsNone(self.h.first_minute())
        with self.assertRaises(KeyError):
            self.h.report("2h")


if __name__ == "__main__":
    unittest.main()

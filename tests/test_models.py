"""Tests for the model switcher's page-side pieces: vLLM's metrics read as a TensorFold /health reading, the models
list, and the switch log's last line. Run from the repo root: python3 -m unittest discover -s tests"""
import importlib.util
import os
import re
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
WEB = os.path.join(HERE, "..", "web")
sys.path.insert(0, WEB)

# the page module reads its config and opens its history database under HOME on import: point both at a temp dir
_home = tempfile.TemporaryDirectory()
os.environ["HOME"] = _home.name
os.environ["GLM_SWITCH_CONF"] = os.path.join(_home.name, "none.env")
_spec = importlib.util.spec_from_file_location("glm_switch_web", os.path.join(WEB, "glm-switch-web.py"))
web = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(web)

# a trimmed copy of the live DeepSeek server's /metrics (2026-11-21): labelled series, created-at gauges, comments
METRICS = """# HELP vllm:num_requests_running Number of requests in model execution batches.
# TYPE vllm:num_requests_running gauge
vllm:num_requests_running{engine="0",model_name="deepseek-v4-flash-vision-exp"} 2.0
vllm:num_requests_waiting{engine="0",model_name="deepseek-v4-flash-vision-exp"} 1.0
vllm:num_requests_waiting_by_reason{engine="0",reason="capacity"} 5.0
vllm:kv_cache_usage_perc{engine="0",model_name="deepseek-v4-flash-vision-exp"} 0.25
vllm:prompt_tokens_total{engine="0",model_name="deepseek-v4-flash-vision-exp"} 407112.0
vllm:prompt_tokens_created{engine="0",model_name="deepseek-v4-flash-vision-exp"} 1.795320611281916e+09
vllm:prompt_tokens_cached_total{engine="0",model_name="deepseek-v4-flash-vision-exp"} 344064.0
vllm:generation_tokens_total{engine="0",model_name="deepseek-v4-flash-vision-exp"} 11434.0
vllm:request_success_total{engine="0",finished_reason="stop"} 30.0
vllm:request_success_total{engine="0",finished_reason="length"} 6.0
vllm:request_success_total{engine="0",finished_reason="abort"} 0.0
vllm:request_success_created{engine="0",finished_reason="stop"} 1.7953206112895827e+09
"""


class VllmHealthTest(unittest.TestCase):
    def test_metrics_become_the_health_fields(self):
        h = web.vllm_health(METRICS)
        self.assertEqual(h["backend"], "vllm")
        self.assertTrue(h["ok"] and h["busy"])
        self.assertEqual((h["requests_running"], h["requests_waiting"]), (2, 1))  # not the by_reason series
        self.assertEqual(h["requests_total"], 36)                                # every finish reason summed
        self.assertEqual((h["prompt_tokens_total"], h["completion_tokens_total"], h["cached_tokens_total"]),
                         (407112, 11434, 344064))
        self.assertEqual(round(100 * h["pool_free_tokens"] / h["pool_tokens"]), 75)
        self.assertEqual(h["streams"]["decoding"], 2)

    def test_no_vllm_metrics_is_not_up(self):
        self.assertIsNone(web.vllm_health("# nothing here\ntensorfold:requests_running 0\n"))

    def test_idle(self):
        h = web.vllm_health("vllm:num_requests_running 0.0\nvllm:num_requests_waiting 0.0\n")
        self.assertFalse(h["busy"])
        self.assertEqual(h["requests_total"], 0)


class ModelsListTest(unittest.TestCase):
    def test_both_models_with_their_weights(self):
        st = {"models": "glm deepseek"}
        weights = {"glm normal": "ready", "glm ablit": "ready", "deepseek normal": "ready", "deepseek ablit": "missing"}
        self.assertEqual(web.models_list(st, weights), [
            {"id": "glm", "name": "GLM-5.3-Flash", "weights": {"normal": "ready", "ablit": "ready"}},
            {"id": "deepseek", "name": "DeepSeek V4 Flash", "weights": {"normal": "ready", "ablit": "missing"}}])

    def test_glm_only_by_default(self):
        self.assertEqual([m["id"] for m in web.models_list({}, {})], ["glm"])


class SwitchLogTest(unittest.TestCase):
    """status() reads the switch log's result line and its first line; check the formats both old and new."""
    PAT = r"(DONE|ROLLED BACK|RESTARTED): serving (\w+)(?: on (\w+))?, took (\d+)s"

    def test_new_and_old_result_lines(self):
        m = re.search(self.PAT, "22:31:02 DONE: serving ablit on deepseek, took 412s")
        self.assertEqual(m.groups(), ("DONE", "ablit", "deepseek", "412"))
        m = re.search(self.PAT, "18:02:11 ROLLED BACK: serving normal, took 402s")
        self.assertEqual(m.groups(), ("ROLLED BACK", "normal", None, "402"))
        with open(os.path.join(WEB, "glm-switch-web.py")) as f:
            self.assertIn(self.PAT, f.read().replace("\\\\", "\\"))


if __name__ == "__main__":
    unittest.main()

"""Tests for the page's "between requests" list: a client is remembered for RECENT_S after its last open connection.
Run from the repo root: python3 -m unittest discover -s tests"""
import importlib.util
import os
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
WEB = os.path.join(HERE, "..", "web")
sys.path.insert(0, WEB)

_home = tempfile.TemporaryDirectory()
os.environ["HOME"] = _home.name
os.environ["GLM_SWITCH_CONF"] = os.path.join(_home.name, "none.env")
_spec = importlib.util.spec_from_file_location("glm_switch_web_recent", os.path.join(WEB, "glm-switch-web.py"))
web = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(web)


def conn(peer, client="agent-a", state="streaming"):
    return {"peer": peer, "client": client, "state": state, "seconds": 1, "bytes_sent": 10, "stuck": False}


class RecentClients(unittest.TestCase):
    def setUp(self):
        web._seen.clear()

    def test_live_client_is_not_listed_as_recent(self):
        self.assertEqual(web.recent_clients([conn("192.0.2.5:1000")], 100.0), [])

    def test_client_between_requests_is_listed_with_its_last_peer(self):
        web.recent_clients([conn("192.0.2.5:1000")], 100.0)
        r = web.recent_clients([], 104.0)
        self.assertEqual(r, [{"client": "agent-a", "peer": "192.0.2.5:1000", "last_seen_s": 4}])

    def test_new_connection_from_same_address_replaces_the_recent_row(self):
        web.recent_clients([conn("192.0.2.5:1000")], 100.0)
        web.recent_clients([], 103.0)
        self.assertEqual(web.recent_clients([conn("192.0.2.5:1001")], 105.0), [])
        self.assertEqual(web.recent_clients([], 106.0)[0]["peer"], "192.0.2.5:1001")

    def test_forgotten_after_recent_s(self):
        web.recent_clients([conn("192.0.2.5:1000")], 100.0)
        self.assertEqual(len(web.recent_clients([], 100.0 + web.RECENT_S)), 1)
        self.assertEqual(web.recent_clients([], 100.0 + web.RECENT_S + 1), [])
        self.assertEqual(web._seen, {})

    def test_newest_first_and_one_row_per_address(self):
        web.recent_clients([conn("192.0.2.5:1000"), conn("192.0.2.5:1002"), conn("198.51.100.7:9", "agent-b")], 100.0)
        web.recent_clients([conn("198.51.100.7:10", "agent-b")], 110.0)
        r = web.recent_clients([], 112.0)
        self.assertEqual([x["client"] for x in r], ["agent-b", "agent-a"])
        self.assertEqual([x["last_seen_s"] for x in r], [2, 12])


if __name__ == "__main__":
    unittest.main()

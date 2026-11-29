"""Tests for the room sensor: reading its HTML page and placing a reading in the zones.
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
_spec = importlib.util.spec_from_file_location("glm_switch_web_room", os.path.join(WEB, "glm-switch-web.py"))
web = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(web)

PAGE = """<div class="card">
  <p class="t">73.6°F</p>
  <p class="h">36% humidity</p>
  <p class="label">23.1°C &bull; updates every 5s</p>
</div>"""


class ParseRoom(unittest.TestCase):
    def test_sensor_page(self):
        self.assertEqual(web.parse_room(PAGE), {"temp_f": 73.6, "temp_c": 23.1, "humidity": 36.0})

    def test_entity_degree_and_no_celsius(self):
        self.assertEqual(web.parse_room("<p>68&deg;F</p><p>41.5 % RH</p>"), {"temp_f": 68.0, "temp_c": 20.0, "humidity": 41.5})

    def test_json_api(self):
        self.assertEqual(web.parse_room('{"temp_c":22.99,"temp_f":73.38,"humidity":34.87}'),
                         {"temp_f": 73.38, "temp_c": 22.99, "humidity": 34.87})
        self.assertEqual(web.parse_room('{"temp_c":20,"humidity":40}'), {"temp_f": 68.0, "temp_c": 20.0, "humidity": 40.0})
        self.assertIsNone(web.parse_room('{"temp_f":73.4}'))
        self.assertIsNone(web.parse_room('{"temp_f":"n/a","humidity":40}'))
        self.assertIsNone(web.parse_room('{"temp_f":73.4,"humidity":140}'))

    def test_missing_or_absurd_values(self):
        self.assertIsNone(web.parse_room("<p>73.6°F</p>"))
        self.assertIsNone(web.parse_room("<html>sensor error</html>"))
        self.assertIsNone(web.parse_room("<p>999°F</p><p>36% humidity</p>"))


class Zones(unittest.TestCase):
    Z = {"green": [65, 78], "warn": [60, 85]}

    def test_bands(self):
        self.assertEqual([web.zone(v, self.Z) for v in (65, 73.6, 78, 78.1, 85, 85.5, 59.9, 62)],
                         ["green", "green", "green", "warn", "warn", "danger", "danger", "warn"])

    def test_status_marks_old_reading_stale(self):
        web._room.update(reading={"temp_f": 73.6, "temp_c": 23.1, "humidity": 36.0}, t=1000.0)
        web._room_hist.clear()
        web._room_hist.extend([(990, 72.0, 35.0), (1000, 73.6, 36.0)])
        st = web.room_status(1010.0)
        self.assertTrue(st["ok"])
        self.assertEqual(st["reading"]["temp_zone"], "green")
        self.assertEqual(st["hour"]["temp_f"], [72.0, 73.6])
        self.assertFalse(web.room_status(1000.0 + web.ROOM_STALE_S + 1)["ok"])


if __name__ == "__main__":
    unittest.main()

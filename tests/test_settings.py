import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from wildcat_abc_notation.settings import MAX_RECENT, Settings


class SettingsTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        patcher = mock.patch.dict(os.environ, {"APPDATA": self._tmp.name, "LOCALAPPDATA": self._tmp.name})
        patcher.start()
        self.addCleanup(patcher.stop)

    def write_file(self, text: str) -> None:
        Settings.file().write_text(text, encoding="utf-8")

    def test_defaults_when_no_file(self):
        self.assertEqual(Settings.load(), Settings())

    def test_file_lives_under_appdata(self):
        self.assertTrue(str(Settings.file()).startswith(self._tmp.name))

    def test_save_and_load_round_trip(self):
        s = Settings()
        s.apply({"theme": "dark", "zoom": 1.5, "tempo": 120, "instrument": 40, "loop": True,
                 "notation_color": "#AABBCC"})
        s.width, s.height, s.maximized = 900, 700, True
        s.save()
        t = Settings.load()
        self.assertEqual((t.theme, t.zoom, t.tempo, t.instrument, t.loop), ("dark", 1.5, 120, 40, True))
        self.assertEqual(t.notation_color, "#aabbcc")
        self.assertEqual((t.width, t.height, t.maximized), (900, 700, True))

    def test_apply_ignores_invalid_values(self):
        s = Settings()
        s.apply({"theme": "neon", "cursor_type": "laser", "notation_color": "red", "paper_color": "#12345",
                 "editor_visible": "yes", "loop": 1, "zoom": "big", "tempo": None, "instrument": 1.5,
                 "editor_width": True})
        self.assertEqual(s, Settings())

    def test_apply_clamps_numbers(self):
        s = Settings()
        s.apply({"zoom": 99, "tempo": 5000, "editor_width": 5, "instrument": 500})
        self.assertEqual((s.zoom, s.tempo, s.editor_width, s.instrument), (3.0, 300, 200, 127))
        s.apply({"zoom": 0, "tempo": -3, "editor_width": 99999, "instrument": -50})
        self.assertEqual((s.zoom, s.tempo, s.editor_width, s.instrument), (0.4, 25, 2000, -1))

    def test_colour_can_be_cleared(self):
        s = Settings()
        s.apply({"paper_color": "#ffffff"})
        s.apply({"paper_color": ""})
        self.assertEqual(s.paper_color, "")

    def test_garbage_files_give_defaults(self):
        for text in ("", "not json", "[1, 2, 3]", "null", '"str"', "{"):
            with self.subTest(text=text):
                self.write_file(text)
                self.assertEqual(Settings.load(), Settings())

    def test_invalid_bytes_give_defaults(self):
        Settings.file().write_bytes(b"\xff\xfe\x00garbage\x80")
        self.assertEqual(Settings.load(), Settings())

    def test_loaded_values_are_validated(self):
        self.write_file(json.dumps({
            "theme": "dark", "zoom": 50, "tempo": "fast", "recent": ["a.abc", 5, None, "b.abc"],
            "width": 50, "height": 800, "maximized": 1,
        }))
        s = Settings.load()
        self.assertEqual(s.theme, "dark")
        self.assertEqual(s.zoom, 3.0)
        self.assertEqual(s.tempo, 100)
        self.assertEqual(s.recent, ["a.abc", "b.abc"])
        self.assertEqual((s.width, s.height), (1280, 800))
        self.assertTrue(s.maximized)

    def test_recent_is_deduplicated_case_insensitively_and_capped(self):
        s = Settings()
        d = Path(self._tmp.name).resolve()
        for i in range(MAX_RECENT + 5):
            (d / f"t{i}.abc").write_text("X:1\n")
            s.add_recent(str(d / f"t{i}.abc"))
        self.assertEqual(len(s.recent), MAX_RECENT)
        s.add_recent(str(d / "T10.ABC"))
        self.assertEqual(s.recent[0].lower(), str(d / "t10.abc").lower())
        self.assertEqual(len([p for p in s.recent if p.lower().endswith("t10.abc")]), 1)

    def test_ui_dict_hides_window_geometry(self):
        ui = Settings().ui_dict()
        for key in ("width", "height", "maximized"):
            self.assertNotIn(key, ui)
        self.assertIn("theme", ui)
        json.dumps(ui)  # JSON-able for the bridge


if __name__ == "__main__":
    unittest.main()

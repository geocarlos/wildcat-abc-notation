import tempfile
import unittest
from pathlib import Path

from wildcat_abc_notation.fileio import MAX_BYTES, NEW_TUNE, read_abc, write_abc


class FileIoTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self._tmp.name)
        self.addCleanup(self._tmp.cleanup)

    def write_raw(self, name: str, data: bytes) -> Path:
        p = self.dir / name
        p.write_bytes(data)
        return p

    def test_utf8_lf(self):
        p = self.write_raw("a.abc", "X:1\nT:Caf\u00e9\nK:C\nCDEF|\n".encode("utf-8"))
        d = read_abc(p)
        self.assertEqual((d.encoding, d.bom, d.newline, d.warning), ("utf-8", False, "\n", ""))
        self.assertIn("Caf\u00e9", d.text)

    def test_utf8_bom_is_stripped_and_remembered(self):
        p = self.write_raw("a.abc", b"\xef\xbb\xbfX:1\nK:C\nC|\n")
        d = read_abc(p)
        self.assertTrue(d.bom)
        self.assertTrue(d.text.startswith("X:1"))

    def test_cp1252_fallback(self):
        p = self.write_raw("a.abc", "T:Caf\u00e9 \u201cx\u201d\n".encode("cp1252"))
        d = read_abc(p)
        self.assertEqual(d.encoding, "cp1252")
        self.assertTrue(d.warning)
        self.assertEqual(d.text, "T:Caf\u00e9 \u201cx\u201d\n")

    def test_crlf_normalised_and_remembered(self):
        p = self.write_raw("a.abc", b"X:1\r\nK:C\r\nC|\r\n")
        d = read_abc(p)
        self.assertEqual(d.newline, "\r\n")
        self.assertNotIn("\r", d.text)

    def test_bare_cr_becomes_lf(self):
        d = read_abc(self.write_raw("a.abc", b"X:1\rK:C\rC|\r"))
        self.assertEqual(d.text, "X:1\nK:C\nC|\n")
        self.assertEqual(d.newline, "\n")

    def test_mixed_newlines_crlf_wins(self):
        d = read_abc(self.write_raw("a.abc", b"X:1\nK:C\r\nC|\n"))
        self.assertEqual(d.newline, "\r\n")
        self.assertEqual(d.text, "X:1\nK:C\nC|\n")

    def test_round_trips_are_byte_identical(self):
        cases = {
            "utf8": "X:1\nT:Caf\u00e9\nK:C\nC|\n".encode("utf-8"),
            "bom": b"\xef\xbb\xbf" + "X:1\nT:\u00fc\nK:C\nC|\n".encode("utf-8"),
            "crlf": b"X:1\r\nK:C\r\nC|\r\n",
            "cp1252": "X:1\nT:Caf\u00e9\nK:C\nC|\n".encode("cp1252"),
            "cp1252-crlf": "X:1\r\nT:Caf\u00e9\r\nK:C\r\n".encode("cp1252"),
        }
        for name, raw in cases.items():
            with self.subTest(name):
                src = self.write_raw(f"{name}.abc", raw)
                d = read_abc(src)
                out = self.dir / f"{name}-out.abc"
                write_abc(out, d.text, newline=d.newline, encoding=d.encoding, bom=d.bom)
                self.assertEqual(out.read_bytes(), raw)

    def test_cp1252_upgrades_to_utf8_for_unencodable_text(self):
        out = self.dir / "u.abc"
        write_abc(out, "T:\u266a note\n", encoding="cp1252")  # U+266A is not in Windows-1252
        self.assertEqual(out.read_bytes(), "T:\u266a note\n".encode("utf-8"))
        self.assertEqual(read_abc(out).encoding, "utf-8")

    def test_bom_only_applies_to_utf8(self):
        out = self.dir / "c.abc"
        write_abc(out, "T:x\n", encoding="cp1252", bom=True)
        self.assertEqual(out.read_bytes(), b"T:x\n")

    def test_invalid_options_fall_back_to_defaults(self):
        out = self.dir / "d.abc"
        write_abc(out, "a\r\nb\n", newline="weird", encoding="latin-9")
        self.assertEqual(out.read_bytes(), b"a\nb\n")

    def test_write_is_atomic_and_leaves_no_temp_files(self):
        out = self.dir / "w.abc"
        out.write_text("old", encoding="utf-8")
        write_abc(out, "new\n")
        self.assertEqual(out.read_text(encoding="utf-8"), "new\n")
        self.assertEqual([p.name for p in self.dir.iterdir()], ["w.abc"])

    def test_failed_write_cleans_up_its_temp_file(self):
        # A non-empty directory at the destination makes the final replace() fail.
        target = self.dir / "sub"
        target.mkdir()
        (target / "x").write_text("x")
        with self.assertRaises(OSError):
            write_abc(target, "data")
        self.assertEqual(sorted(p.name for p in self.dir.iterdir()), ["sub"])
        self.assertEqual((target / "x").read_text(), "x")

    def test_too_large_file_is_refused(self):
        p = self.dir / "big.abc"
        with p.open("wb") as f:
            f.truncate(MAX_BYTES + 1)
        with self.assertRaises(ValueError):
            read_abc(p)

    def test_new_tune_is_valid_header(self):
        self.assertTrue(NEW_TUNE.startswith("X:1\n"))
        self.assertIn("\nK:", NEW_TUNE)


if __name__ == "__main__":
    unittest.main()

import unittest
import struct
import sys
import zlib
from pathlib import Path
from unittest.mock import patch
from ops.check_visual import (check_privacy, compare, image_digest, prepare, screen_metadata,
                              trusted_baseline, SCREENS)


def chunk(kind, data):
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))


def sample_png(pixels=b"\0abc", width=1, extra=b""):
    header = struct.pack(">II5B", width, 1, 8, 2, 0, 0, 0)
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + extra
            + chunk(b"IDAT", zlib.compress(pixels)) + chunk(b"IEND", b""))


class VisualGate(unittest.TestCase):
    def test_actual_scene_environment_and_digest(self):
        record = dict(platform=sys.platform, release="test", arch="test", browser="test", fonts=10,
                      viewport=[390, 844], theme="light", locale="zh-CN", timezone="UTC", dpr=1,
                      motion="reduce", sha256="a"*64)
        digest = record["sha256"]
        self.assertEqual(screen_metadata(record, "mobile", digest)["theme"], "light")
        dark = {**record, "theme": "dark", "viewport": [1440, 900]}
        self.assertEqual(screen_metadata(dark, "readingdark", digest)["theme"], "dark")
        self.assertEqual(screen_metadata(record, "compactlight", digest)["theme"], "light")
        for wrong in ("readinglight", "panellight", "compactdark", "mobile"):
            with self.assertRaises(ValueError):
                screen_metadata(dark, wrong, digest)
        for bad in [dict(viewport=[1280, 800]), dict(sha256="b"*64), dict(theme="dark"),
                    dict(dpr=True), dict(motion="no-preference"), dict(fonts=0)]:
            with self.assertRaises(ValueError):
                screen_metadata({**record, **bad}, "mobile", digest)
        with self.assertRaises(ValueError):
            image_digest(sample_png(), [390, 844])

    def test_no_screen_text_in_privacy_errors(self):
        with self.assertRaises(ValueError) as error:
            check_privacy(b"private-fixture", [b"private-fixture"])
        self.assertNotIn("private-fixture", str(error.exception))

    def test_correct_crc_does_not_prove_a_decodable_frame(self):
        self.assertEqual(len(image_digest(sample_png())), 64)
        for fake in [sample_png(width=0), sample_png(width=2), sample_png(b"\x05abc"),
                     sample_png(b"\0" * 50000), sample_png(extra=chunk(b"IDAT", b"broken")),
                     sample_png(extra=chunk(b"tEXt", b"private"))]:
            with self.subTest(length=len(fake)), self.assertRaises(ValueError):
                image_digest(fake)

    def test_no_self_approval_and_exact_environment(self):
        sample = {"environment": {"browser": "test"}, "images": {name: "sample" for name in SCREENS}}
        self.assertIn("待人工", compare(sample, None, False))
        approved = {**sample, "approved": True}
        self.assertIn("匹配", compare(sample, approved, True))
        for bad in [None, sample, {**approved, "approved": "false"}, {**approved, "environment": {}},
                    {**approved, "images": {"home": "changed"}}]:
            with self.assertRaises(ValueError):
                compare(sample, bad, True)

    def test_only_independent_commit_may_supply_baseline(self):
        head, ref = "a"*40, "b"*40
        path = Path("e2e/baselines/test.json")
        with patch.object(Path, "exists", return_value=True):
            for source in [head, "", "main"]:
                with self.assertRaises(ValueError):
                    trusted_baseline(path, source, head)
            with patch("ops.check_visual.git", side_effect=[b"commit", b"100644 blob id", b"{}"]), \
                    patch.object(Path, "read_bytes", return_value=b'{"approved":true}'):
                with self.assertRaises(ValueError):
                    trusted_baseline(path, ref, head)
        with patch.object(Path, "exists", return_value=False), \
                patch("ops.check_visual.git", side_effect=[b"commit", b"100644 blob id", b'{"approved":true}']) as read:
            self.assertTrue(trusted_baseline(path, ref, head)["approved"])
            read.assert_called_with("cat-file", "blob", ref + ":" + path.as_posix())
        for mode, data in [(b"120000", b'{"approved":true}'),
                           (b"100644", b'{"approved":false,"approved":true}')]:
            with patch("ops.check_visual.git", side_effect=[b"commit", mode + b" blob id", data]), \
                    self.assertRaises(ValueError):
                trusted_baseline(path, ref, head)

    def test_incomplete_and_stale_candidates(self):
        with self.assertRaises(ValueError):
            image_digest(b"\x89PNG\r\n\x1a\n")
        with patch.object(Path, "unlink", autospec=True) as remove:
            prepare()
            for scene in SCREENS:
                remove.assert_any_call(Path(f"reports/chromium-{scene}.png"), missing_ok=True)
            for name in ["webkit-model.png", "firefox-page.json", "chromium-3d.json",
                         "chromium-home.screen.json"]:
                remove.assert_any_call(Path("reports") / name, missing_ok=True)

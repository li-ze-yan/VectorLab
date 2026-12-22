import contextlib
import io
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from ops import check_privacy as privacy


class PrivacyTests(unittest.TestCase):
    def test_sensitive_filenames(self):
        for path in ("proj-spec/SERVER.md", "proj-spec/server.dev.md", "ops/install.sh",
                     ".local/.env.example", ".local/note.md", "config/.env", ".env.prod",
                     ".ssh/id_ed25519", "key.pem", "id_rsa", "secret.yaml"):
            with self.subTest(path=path):
                self.assertRegex(path, privacy.PRIVATE_PATH)
        self.assertNotRegex("config/.env.example", privacy.PRIVATE_PATH)

    def test_sensitive_content(self):
        for data in (b"-----BEGIN " + b"OPENSSH PRIVATE KEY-----", b"ghp_" + b"x" * 36,
                     b"api_key=" + b"fake" * 4, b"https://192." + b"0.2.1:1234",
                     b"2001:db8" + b"::1", b"ssh-ed25519 " + b"A" * 60):
            self.assertTrue(privacy.risk(data))
        self.assertTrue(privacy.risk(b"text with a local marker", [b"local marker"]))
        for allowed in (b"API_KEY=your_token", b"TOKEN=${{ github.token }}", b"127.0.0.1",
                        b"[::1]", b"items[::2]", b"items[1::2]"):
            self.assertIsNone(privacy.risk(allowed))

    def test_message_not_echoed(self):
        with tempfile.TemporaryDirectory() as tmp, contextlib.redirect_stderr(io.StringIO()) as err:
            message = Path(tmp) / "message"
            payload = "github_pat_" + "x" * 48
            message.write_text("测试 " + payload)
            self.assertEqual(privacy.check(["--message", str(message)]), 1)
            self.assertNotIn(payload, err.getvalue())

    def test_index_and_history_read_git_objects(self):
        header = b":000000 100644 x y A\0example.txt\0"
        with patch.object(privacy, "git", side_effect=[header, b"33", b"sk-" + b"X" * 30]), \
                contextlib.redirect_stderr(io.StringIO()) as err:
            self.assertEqual(privacy.check(["--staged"]), 1)
            self.assertIn("example.txt", err.getvalue())
        with patch.object(privacy, "git", side_effect=[b"false", header, b"4", b"safe", b"ghp_" + b"x" * 36]), \
                contextlib.redirect_stderr(io.StringIO()) as err:
            self.assertEqual(privacy.check(["--all"]), 1)
            self.assertIn("提交说明", err.getvalue())

"""Exercise the real builder, archive format, HTTP checks and recovery together."""

import hashlib
from http.client import HTTPConnection
from http.server import HTTPServer, SimpleHTTPRequestHandler
import io
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch

from ops.release import ReleaseError, ReleaseStore, check_http


PROJECT = Path(__file__).resolve().parents[1]


class ProductionTests(unittest.TestCase):
    def test_failure_after_switch_restores_a_serving_copy(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        old, new = "1" * 40, "2" * 40
        versions_seen = []

        class Site(SimpleHTTPRequestHandler):
            def __init__(self, *args):
                super().__init__(*args, directory=str(root / "current"))

            def log_message(self, *args):
                pass

            def do_GET(self):
                if self.path == "/":
                    active = (root / "current/version.txt").read_text().strip()
                    versions_seen.append(active)
                    if active == new:
                        self.send_error(503)
                        return
                super().do_GET()

        httpd = HTTPServer(("127.0.0.1", 0), Site)
        self.addCleanup(httpd.server_close)
        thread = threading.Thread(target=httpd.serve_forever, args=(0.02,), daemon=True)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(httpd.shutdown)

        def check(sha):
            def connect(host, timeout):
                return HTTPConnection(host, httpd.server_port, timeout=timeout)
            with patch("ops.release.http.client.HTTPConnection", connect):
                check_http("localhost", sha)

        store = ReleaseStore(root, check)

        def publish(sha):
            output = root / sha
            subprocess.run([sys.executable, PROJECT / "ops/build.py", sha, output], check=True)
            data = subprocess.check_output(["tar", "-czf", "-", "-C", output, "."])
            store.deploy(sha, hashlib.sha256(data).hexdigest(), io.BytesIO(data))

        publish(old)
        with self.assertRaisesRegex(ReleaseError, "503"):
            publish(new)
        self.assertEqual(versions_seen, [old, new, old])
        self.assertEqual((root / "current/version.txt").read_text().strip(), old)

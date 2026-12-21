import hashlib
import io
import tarfile
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from ops.release import ReleaseError, ReleaseStore


FIRST = "a" * 40
SECOND = "b" * 40


def package(sha, asset, extra=None):
    files = {
        "index.html": f"<html><body>Vector Lab {sha}</body></html>".encode(),
        "version.txt": f"{sha}\n".encode(),
        "assets/logo.bin": asset,
    }
    data = io.BytesIO()
    with tarfile.open(fileobj=data, mode="w:gz") as archive:
        for name, body in files.items():
            member = tarfile.TarInfo(name)
            member.size = len(body)
            archive.addfile(member, io.BytesIO(body))
        if extra is not None:
            archive.addfile(extra)
    return data.getvalue()


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name) / "store"
        root.mkdir()
        self.current = root / "current"
        self.checks = []
        self.unhealthy = None
        self.store = ReleaseStore(root, self.check)
        self.first = package(FIRST, b"original\x00asset")
        self.second = package(SECOND, b"changed asset")

    def check(self, sha):
        # Inspect the live files at check time, including during recovery.
        self.checks.append((sha, (self.current / "version.txt").read_text().strip()))
        if sha == self.unhealthy:
            raise ReleaseError("simulated health check failure")

    def deploy(self, sha, data):
        self.store.deploy(sha, hashlib.sha256(data).hexdigest(), io.BytesIO(data))

    def assert_first_live(self):
        self.assertTrue(self.current.is_symlink())
        self.assertEqual((self.current / "version.txt").read_text(), FIRST + "\n")
        self.assertIn(FIRST, (self.current / "index.html").read_text())
        self.assertEqual((self.current / "assets/logo.bin").read_bytes(), b"original\x00asset")

    def test_release_retry_preserves_manual_rollback_target(self):
        self.deploy(FIRST, self.first)
        self.assert_first_live()
        self.assertEqual(self.checks[-1], (FIRST, FIRST))
        self.deploy(SECOND, self.second)
        self.assertEqual(self.checks[-1], (SECOND, SECOND))
        self.assertEqual((self.current / "assets/logo.bin").read_bytes(), b"changed asset")
        self.deploy(SECOND, self.second)
        self.store.rollback()
        self.assert_first_live()
        self.assertEqual(self.checks[-1], (FIRST, FIRST))

    def test_failed_upgrade_restores_and_rechecks_previous_files(self):
        self.deploy(FIRST, self.first)
        self.unhealthy = SECOND
        with self.assertRaises(ReleaseError):
            self.deploy(SECOND, self.second)
        self.assert_first_live()
        self.assertEqual(self.checks[-2:], [(SECOND, SECOND), (FIRST, FIRST)])

    def test_damaged_current_can_be_recovered_manually(self):
        self.deploy(FIRST, self.first)
        self.deploy(SECOND, self.second)
        (self.current / "index.html").unlink()
        self.store.rollback()
        self.assert_first_live()

    def test_backup_write_failure_prevents_switch(self):
        self.deploy(FIRST, self.first)
        copy = self.store._copy

        def fail_backup(source, sha):
            if sha == FIRST:
                raise OSError("backup storage full")
            return copy(source, sha)

        with patch.object(self.store, "_copy", fail_backup):
            with self.assertRaisesRegex(OSError, "backup storage full"):
                self.deploy(SECOND, self.second)
        self.assert_first_live()
        self.assertEqual(self.checks, [(FIRST, FIRST)])

    def test_no_rollback_target_on_first_release(self):
        self.deploy(FIRST, self.first)
        with self.assertRaisesRegex(ReleaseError, "no previous"):
            self.store.rollback()
        self.assert_first_live()

    def test_corrupt_backup_is_not_activated(self):
        self.deploy(FIRST, self.first)
        self.deploy(SECOND, self.second)
        (self.store.previous / "assets/logo.bin").write_bytes(b"broken")
        with self.assertRaises(ReleaseError):
            self.store.rollback()
        self.assertEqual((self.current / "version.txt").read_text().strip(), SECOND)

    def test_superseded_commit_never_activated(self):
        self.deploy(FIRST, self.first)
        self.store.is_latest = lambda sha: sha == FIRST
        self.deploy(SECOND, self.second)
        self.assert_first_live()
        self.assertEqual(self.checks, [(FIRST, FIRST)])

    def test_failed_first_release_removes_live_link(self):
        self.unhealthy = FIRST
        with self.assertRaises(ReleaseError):
            self.deploy(FIRST, self.first)
        self.assertIn((FIRST, FIRST), self.checks)
        self.assertFalse(self.current.is_symlink())
        self.assertFalse(self.current.exists())

    def test_bad_digest_does_not_replace_live_release(self):
        self.deploy(FIRST, self.first)
        with self.assertRaises(ReleaseError):
            self.store.deploy(SECOND, "0" * 64, io.BytesIO(self.second))
        self.assert_first_live()

    def test_wrong_version_does_not_replace_live_release(self):
        self.deploy(FIRST, self.first)
        with self.assertRaises(ReleaseError):
            self.deploy(SECOND, package("c" * 40, b"wrong version"))
        self.assert_first_live()
        self.assertNotIn((SECOND, "c" * 40), self.checks)

    def test_unsafe_members_are_rejected_before_activation(self):
        self.deploy(FIRST, self.first)
        escaped = tarfile.TarInfo("../escaped")
        link = tarfile.TarInfo("assets/link")
        link.type = tarfile.SYMTYPE
        link.linkname = "../../outside"
        for member in (escaped, link):
            with self.subTest(member=member.name):
                with self.assertRaises(ReleaseError):
                    self.deploy(SECOND, package(SECOND, b"new", member))
                self.assert_first_live()
                self.assertNotIn((SECOND, SECOND), self.checks)

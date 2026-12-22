import hashlib
import io
import shutil
import tarfile
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from ops import evidence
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

    def test_recovery_rejects_backup_links_even_when_contents_match(self):
        self.deploy(FIRST, self.first)
        self.deploy(SECOND, self.second)
        asset = self.store.previous / "assets/logo.bin"
        external = self.current.parent / "external"
        asset.rename(external)
        asset.symlink_to(external)
        with self.assertRaises(ReleaseError):
            self.store.rollback(operation_id="linked", expected=SECOND, target=FIRST, allowed=lambda: True)
        self.assertEqual((self.current / "version.txt").read_text().strip(), SECOND)

    def test_recovery_requires_managed_live_identity_even_when_version_matches(self):
        self.deploy(FIRST, self.first)
        self.deploy(SECOND, self.second)
        outside = self.current.parent / "unmanaged"
        shutil.copytree(self.current.resolve().parent, outside)
        self.store._point(self.current, outside / "site")
        with self.assertRaises(ReleaseError):
            self.store.rollback(operation_id="unknown", expected=SECOND, target=FIRST, allowed=lambda: True)
        self.assertEqual(self.current.resolve(), (outside / "site").resolve())

    def test_automatic_recovery_does_not_log_private_diagnostics(self):
        self.deploy(FIRST, self.first)

        def check(sha):
            if sha == SECOND:
                raise OSError("fixture-private-detail")
            self.check(sha)

        self.store.check = check
        with self.assertLogs("release", level="ERROR") as logs, self.assertRaises(ReleaseError) as error:
            self.deploy(SECOND, self.second)
        self.assertNotIn("fixture-private-detail", str(error.exception) + str(logs.output))
        self.assert_first_live()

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

    def test_failed_initial_deployment_cannot_be_reactivated_by_a_retry(self):
        self.unhealthy = FIRST
        digest = hashlib.sha256(self.first).hexdigest()
        for _ in range(2):
            restarted = ReleaseStore(self.current.parent, self.check)
            with self.assertRaises(ReleaseError):
                restarted.deploy(FIRST, digest, io.BytesIO(self.first), operation_id="first",
                                 recovery_allowed=lambda: True)
            self.unhealthy = None
            self.assertFalse(self.current.is_symlink())
        self.assertEqual(self.checks, [(FIRST, FIRST)])

    def test_unknown_live_entry_is_never_overwritten(self):
        self.current.write_text("unknown")
        with self.assertRaises(ReleaseError):
            self.deploy(FIRST, self.first)
        self.assertEqual(self.current.read_text(), "unknown")

    def test_identical_manual_recovery_after_interrupted_journal_write(self):
        self.deploy(FIRST, self.first)
        self.deploy(SECOND, self.second)
        request = dict(operation_id="manual-1", expected=SECOND, target=FIRST, allowed=lambda: True)
        persist = self.store._persist

        def interrupt(path, record):
            if record["state"] == "done":
                raise InterruptedError
            persist(path, record)

        with patch.object(self.store, "_persist", interrupt), self.assertRaises(InterruptedError):
            self.store.rollback(**request)
        self.assert_first_live()
        restarted = ReleaseStore(self.current.parent, self.check)
        with patch.object(restarted, "_point", side_effect=AssertionError):
            self.assertEqual(restarted.rollback(**request), FIRST)
            self.assertEqual(restarted.rollback(**request), FIRST)
        with self.assertRaises(ReleaseError):
            restarted.rollback(**{**request, "target": "c" * 40})

    def test_auto_recovery_replay_does_not_reactivate_failed_release(self):
        self.deploy(FIRST, self.first)
        self.unhealthy = SECOND
        persist = self.store._persist

        def interrupt(path, record):
            if record["state"] == "done":
                raise InterruptedError
            persist(path, record)

        def retry():
            with self.assertRaises(ReleaseError):
                self.store.deploy(SECOND, hashlib.sha256(self.second).hexdigest(),
                                  io.BytesIO(self.second), operation_id="deploy-1",
                                  recovery_allowed=lambda: True)
            self.assert_first_live()

        with patch.object(self.store, "_persist", interrupt):
            retry()
        with patch.object(self.store, "_point", side_effect=AssertionError):
            # Recovery retries must remain available even after release evidence has expired.
            with self.assertRaisesRegex(ReleaseError, "already rolled back"):
                evidence.activate(self.store, dict(sha=SECOND, run="deploy-1"), b"", lambda: self.fail("unexpected check"),
                                  lambda: True, "deploy-1")
            retry()
            retry()

    def test_recovery_rejects_late_request_bad_backup_and_failed_verification(self):
        self.deploy(FIRST, self.first)
        self.deploy(SECOND, self.second)
        request = dict(operation_id="r1", expected=SECOND, target=FIRST, allowed=lambda: True)
        with self.assertRaises(ReleaseError):
            self.store.rollback(**{**request, "allowed": lambda: False})
        archive = self.store.previous / "assets/logo.bin"
        saved = archive.read_bytes()
        archive.write_bytes(b"damaged")
        with self.assertRaises(ReleaseError):
            self.store.rollback(**request)
        archive.write_bytes(saved)
        self.unhealthy = FIRST
        for _ in range(2):
            with self.assertRaises(ReleaseError):
                self.store.rollback(**request)
            self.assert_first_live()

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

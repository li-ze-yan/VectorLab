import base64
import copy
import hashlib
import io
from pathlib import Path
import tarfile
import tempfile
import unittest
from unittest.mock import patch

from ops import evidence
from ops.release import ReleaseError, ReleaseStore, package_static, verify_static


SHA = "a" * 40


def fixture(kind, digest):
    command = dict(kind=kind, repository="fixture/site", sha=SHA, run="31", attempt="2", digest=digest)
    origin = dict(branch="main", workflow="reviewed", workflowDigest="b" * 64)
    policy = dict(kind=kind, repository=command["repository"], version="f" * 40,
                  required={"workspace": 90, "compatibility": 80}, events=["push", "workflow_dispatch"],
                  exceptions={"waiver": dict(scope="fixture/version", revoked=False, expiresAt=130)}, **origin)
    run = dict(**command, **origin, event="push", latest=True, policy=policy["version"],
               artifactExpiresAt=150, exceptions={"waiver": "fixture/version"},
               jobs={key: dict(conclusion="success", completedAt=100) for key in policy["required"]})
    if kind == "static":
        command.update(policy=policy["version"], expires=130)
    return command, policy, run


class EvidenceTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        self.site = root / "static"
        self.site.mkdir()
        (self.site / "version.txt").write_text(SHA + "\n")
        (self.site / "index.html").write_text(
            f'<meta name="revision" content="{SHA}"><a href="version.txt"><code>{SHA[:12]}</code></a>'
        )
        self.data, digest = package_static(self.site, SHA)
        self.command, self.policy, self.run_evidence = fixture("static", digest)
        self.store = ReleaseStore(root, lambda sha: self.assertEqual(sha, SHA))

    def test_three_entries_share_check_matrix(self):
        for entry in ["automatic", "manual", "scheduled-dispatch"]:
            run = self.run_evidence
            run["event"] = "push" if entry == "automatic" else "workflow_dispatch"
            self.assertEqual(evidence.handoff(self.command, self.policy, run, self.data, 129), 130)
            for key, bad in (("repository", "other/repo"), ("sha", "d" * 40),
                             ("attempt", "1"), ("run", "22"), ("branch", "dev"),
                             ("digest", "d" * 64), ("latest", False), ("policy", "d" * 40),
                             ("workflow", "same-label"), ("workflowDigest", "2" * 64),
                             ("event", "other"), ("jobs", {}), ("artifactExpiresAt", 109),
                             ("exceptions", {}), ("exceptions", {"waiver": "wrong scope"})):
                with self.subTest(entry=entry, key=key), self.assertRaises(ReleaseError):
                    evidence.handoff(self.command, self.policy, {**run, key: bad}, self.data, 110)
            for result in ["cancelled", "skipped", "timed_out", "failure", None]:
                bad = copy.deepcopy(run)
                bad["jobs"]["workspace"]["conclusion"] = result
                with self.subTest(entry=entry, result=result), self.assertRaises(ReleaseError):
                    evidence.handoff(self.command, self.policy, bad, self.data, 110)

    def test_expired_report_or_revoked_exception(self):
        policy = self.policy
        for source, at in [("workspace", 110), ("compatibility", 115)]:
            with self.subTest(source=source), self.assertRaises(ReleaseError):
                expired = {**policy, "required": {**policy["required"], source: at - 100}}
                evidence.handoff(self.command, expired, self.run_evidence, self.data, at)
        policy["exceptions"]["waiver"]["revoked"] = True
        with self.assertRaises(ReleaseError):
            evidence.handoff(self.command, policy, self.run_evidence, self.data, 110)

    def test_independent_rechecks_at_activation(self):
        def activate(clock):
            evidence.activate(self.store, self.command, self.data,
                              lambda: (self.policy, self.run_evidence), lambda: True, "31", clock)
        for at in (130, 131):
            with self.assertRaises(ReleaseError):
                evidence.handoff(self.command, self.policy, self.run_evidence, self.data, at)
            times = iter([129, at])
            with self.assertRaises(ReleaseError):
                activate(lambda: next(times))
            self.assertFalse(self.store.current.exists())
        activate(lambda: 129)
        self.assertTrue(self.store.current.exists())

    def test_activation_binds_handoff_policy_expiry_and_stable_operation(self):
        changed = "d" * 40
        for operation, command, policy, run in [
            ("32", self.command, self.policy, self.run_evidence),
            ("31", {**self.command, "expires": 131}, self.policy, self.run_evidence),
            ("31", self.command, {**self.policy, "version": changed},
             {**self.run_evidence, "policy": changed}),
        ]:
            with self.subTest(operation=operation, policy=policy["version"]), self.assertRaises(ReleaseError):
                evidence.activate(self.store, command, self.data, lambda: (policy, run),
                                  lambda: True, operation, lambda: 120)
            self.assertFalse(self.store.current.exists())

    def test_invalid_exact_archive_at_all_stages_even_with_matching_digest(self):
        for extra in (None, "more.txt", "version.txt", "./version.txt", "link", "metadata"):
            output = io.BytesIO()
            style = tarfile.PAX_FORMAT if extra == "metadata" else tarfile.USTAR_FORMAT
            with tarfile.open(fileobj=output, mode="w:gz", format=style) as archive:
                archive.add(self.site / "index.html", "index.html")
                if extra == "metadata":
                    archive.add(self.site / "version.txt", "version.txt")
                elif extra is not None:
                    archive.add(self.site / "version.txt", "version.txt")
                    entry = tarfile.TarInfo(extra)
                    if extra == "link":
                        entry.type = tarfile.SYMTYPE
                        entry.linkname = "index.html"
                    archive.addfile(entry)
            data = output.getvalue()
            digest = hashlib.sha256(data).hexdigest()
            command, policy, run = fixture("static", digest)
            with self.subTest(extra=extra, stage="build"), self.assertRaises(ReleaseError):
                verify_static(data, digest, SHA)
            with self.subTest(extra=extra, stage="publish"), self.assertRaises(ReleaseError):
                evidence.handoff(command, policy, run, data, 120)
            with self.subTest(extra=extra, stage="activate"), self.assertRaises(ReleaseError):
                evidence.activate(self.store, command, data, lambda: (policy, run),
                                  lambda: True, "31", lambda: 120)
            self.assertFalse(self.store.current.exists())

    @patch("ops.evidence.scan")
    def test_npm_evidence_is_bound_to_source_files_rescan_and_decision(self, scan):
        data = b"fixture package"
        digest = hashlib.sha512(data).hexdigest()
        command, policy, run = fixture("npm", digest)
        command.update(name="fixture", version="0.1.0")
        policy["package"] = command["name"]
        policy["license"] = "MIT"
        policy["maxAge"] = {"package": 60, "supply": 45, "rescan": 30}
        metadata = dict(name="fixture", version="0.1.0", license="MIT", dependencies={"lib": "1.0.0"})
        package = dict(**metadata, access="public", sha512=digest, metadata=metadata,
                       files=[dict(path="package/dist/index.js", sha256="0" * 64),
                              dict(path="package/dist/index.d.ts", sha256="1" * 64)])
        scan.return_value = package
        report = dict(repository=command["repository"], sha=SHA, run="31", attempt="2",
                      package=package, consumers=["pnpm", "npm"], checkedAt=98,
                      resolutions={}, sourceSha256="d"*64, lockSha256="a"*64,
                      supply=dict(checkedAt=99, lockSha256="a"*64, reportSha256="b"*64, sbomSha256="c"*64))
        inline = [dict(entry="@vector-lab/motion/" + name, version="0.1.0", sourceSha256="1"*64,
                       jsSha256="2"*64, typesSha256="3"*64) for name in ("presets", "react")]
        report["supply"]["rebuild"] = dict(entry="fixture", inline=inline, sourceSha256="a"*64,
                                           buildConfigSha256="b"*64, typesConfigSha256="c"*64,
                                           jsSha256="0"*64, typesSha256="1"*64)
        report["supply"]["uiRebuildSha256"] = evidence.fingerprint(report["supply"]["rebuild"])
        for tool in report["consumers"]:
            integrity = "sha512-" + base64.b64encode(bytes.fromhex(digest)).decode("ascii")
            result = dict(tool=tool, archiveSha512=digest, lockSha256="c"*64, roots=["fixture@0.1.0"],
                          components=[dict(id="fixture@0.1.0", role="candidate", source="archive",
                                           dependsOn=["lib@1.0.0"], integrity=integrity),
                                      dict(id="lib@1.0.0", role="external", source="npm",
                                           dependsOn=[], integrity=integrity)])
            result["sha256"] = evidence.fingerprint(result)
            report["supply"][tool + "ResolutionSha256"] = result["sha256"]
            report["resolutions"][tool] = result
        run["reportDigest"] = evidence.fingerprint(report)
        rescan = dict(checkedAt=101, passed=True, package=package)
        approval = dict(approved=True, approvedAt=102,
                        evidence=evidence.fingerprint([command, policy, run, report, rescan]))

        def inspect(at=129, archive=data, machine=report, local=rescan, decision=approval):
            return evidence.inspect_npm(command, policy, run, archive, machine, local, at, decision)

        self.assertEqual(inspect(), 130)
        # 即使重新计算了复建摘要，缺项、混版、重复入口或范围扩大依然拒绝。
        for changed in [[], [inline[0]] * 2, inline[::-1], [*inline, inline[0]],
                        [inline[0], {**inline[1], "version": "1.0.0"}],
                        [inline[0], {**inline[1], "entry": "other/react"}],
                        [inline[0], {**inline[1], "typesSha256": "invalid"}]]:
            altered = copy.deepcopy(report)
            altered["supply"]["rebuild"]["inline"] = changed
            altered["supply"]["uiRebuildSha256"] = evidence.fingerprint(altered["supply"]["rebuild"])
            with self.assertRaises(ReleaseError):
                evidence.verify_consumers(altered)
        # 即使替换后的报告取得新的外层摘要，内部解析、复建与原包仍须逐项匹配。
        for mutate in [
            lambda r: r.pop("resolutions"),
            lambda r: r["resolutions"].pop("pnpm"),
            lambda r: r["resolutions"].update(pnpm=r["resolutions"]["npm"]),
            lambda r: r["supply"].update(pnpmResolutionSha256="0"*64),
            lambda r: r["supply"]["rebuild"].update(typesSha256="e"*64),
            lambda r: r["supply"]["rebuild"].update(inline=["fixture"]),
            lambda r: r["supply"]["rebuild"]["inline"][1].update(jsSha256="1"*64),
            lambda r: r["resolutions"]["npm"].update(archiveSha512="0"*128),
            lambda r: r["resolutions"]["npm"]["components"].pop(),
            lambda r: r["resolutions"]["pnpm"]["components"][1].update(integrity="changed"),
        ]:
            altered = copy.deepcopy(report)
            mutate(altered)
            with patch.dict(run, reportDigest=evidence.fingerprint(altered)):
                binding = evidence.fingerprint([command, policy, run, altered, rescan])
                with self.assertRaises(ReleaseError):
                    inspect(machine=altered, decision={**approval, "evidence": binding})
        scan.return_value = {}
        with self.assertRaises(ReleaseError):
            inspect()
        scan.return_value = package
        for name, limit in [("package", 31), ("supply", 30), ("rescan", 28)]:
            with patch.dict(policy["maxAge"], {name: limit}):
                fingerprint = evidence.fingerprint([command, policy, run, report, rescan])
                with self.assertRaises(ReleaseError):
                    inspect(decision={**approval, "evidence": fingerprint})
        changed = {**report, "supply": {**report["supply"], "sbomSha256": "d"*64}}
        fingerprint = evidence.fingerprint([command, policy, run, changed, rescan])
        with self.assertRaises(ReleaseError):
            inspect(machine=changed, decision={**approval, "evidence": fingerprint})
        for license_id in ("UNLICENSED", None):
            metadata["license"] = license_id
            run["reportDigest"] = evidence.fingerprint(report)
            fingerprint = evidence.fingerprint([command, policy, run, report, rescan])
            with self.assertRaises(ReleaseError):
                inspect(decision={**approval, "evidence": fingerprint})
        metadata["license"] = "MIT"
        run["reportDigest"] = evidence.fingerprint(report)
        for invalid in [
            dict(at=130), dict(at=131), dict(archive=data + b"repacked"),
            dict(machine={**report, "attempt": "1"}), dict(machine={**report, "consumers": ["npm"]}),
            dict(local={**rescan, "passed": False}), dict(local={**rescan, "checkedAt": 102}),
            dict(decision={**approval, "approved": False}),
        ]:
            with self.assertRaises(ReleaseError):
                inspect(**invalid)
        with self.assertRaises(ReleaseError):
            evidence.inspect_npm(command, policy, run, data, report, rescan, 129, {})
        policy["exceptions"]["waiver"]["revoked"] = True
        with self.assertRaises(ReleaseError):
            inspect()

"""模拟只读 GitHub 响应，不依赖远端、令牌或生产配置。"""

from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from ops.release import ReleaseError, package_static
from ops.workflow_gate import CHECK_STEPS, PROTECTED, REQUIRED, WORKFLOW, decision, rules


class GateTests(unittest.TestCase):
    def test_all_layered_rule_modules_are_protected(self):
        root = Path(__file__).resolve().parents[1]
        modules = {p.relative_to(root).as_posix()
                   for p in (root / "packages/eslint-plugin").glob("*.mjs")
                   if not p.name.endswith(".test.mjs")}
        self.assertTrue(modules)
        self.assertFalse(modules - PROTECTED)

    def test_ci_frozen_installs_disable_scripts_before_supply_check(self):
        workflow = Path(__file__).resolve().parents[1] / ".github/workflows/check-dev.yml"
        installs = [line.split() for line in workflow.read_text().splitlines()
                    if line.strip().startswith("pnpm install ")]
        self.assertEqual(len(installs), 2)
        for command in installs:
            self.assertIn("--frozen-lockfile", command)
            self.assertIn("--ignore-scripts", command)

    def setUp(self):
        sha = "1" * 40
        with tempfile.TemporaryDirectory() as tmp:
            site = Path(tmp)
            (site / "version.txt").write_text(sha + "\n")
            (site / "index.html").write_text(
                f'<meta name="revision" content="{sha}"><a href="version.txt"><code>{sha[:12]}</code></a>'
            )
            self.data, digest = package_static(site, sha)
        self.env = dict(GITHUB_SHA=sha, GITHUB_REPOSITORY="fixture/site", GITHUB_RUN_ID="42",
                        GITHUB_RUN_ATTEMPT="1", GITHUB_EVENT_NAME="push", POLICY="2" * 40,
                        BASELINE="3" * 40, SHA256=digest, ARTIFACT_ID="91")
        self.tree = dict(truncated=False, tree=[
            dict(path=p, type="blob", mode="100644", sha="4" * 40)
            for p in sorted(PROTECTED)
        ])
        self.policy = dict(kind="static", repository="fixture/site", version=self.env["POLICY"],
                           contract=self.env["BASELINE"], branch="main", events=["push"],
                           workflow=WORKFLOW, workflowDigest=rules(self.tree, ["ops/build.py"]),
                           required={name: 60 for name in REQUIRED}, exceptions={}, protected=["ops/build.py"])
        self.source = dict(id=42, run_attempt=1, head_branch="main", head_sha=sha, path=WORKFLOW,
                           event="push", repository=dict(full_name="fixture/site"),
                           head_repository=dict(full_name="fixture/site"))
        self.jobs = [dict(name=name, run_id=42, run_attempt=1, head_sha=sha, conclusion="success", status="completed",
                          steps=[dict(name=step, status="completed", conclusion="success") for step in CHECK_STEPS[name]],
                          completed_at="1970-01-01T00:01:00Z") for name in REQUIRED]
        self.artifact = dict(id=91, name=f"site-{sha}-1", expired=False, expires_at="1970-01-01T00:01:59Z")
        self.latest = dict(id=42, run_attempt=1)
        self.responses = {
            "git/ref/heads/main": dict(object=dict(sha=sha)),
            "git/commits/" + sha: dict(tree=dict(sha="4" * 40)),
            "git/trees/" + "4" * 40 + "?recursive=1": self.tree,
            "actions/runs/42": self.source,
            "actions/workflows/production.yml/runs?branch=main&per_page=1": dict(workflow_runs=[self.latest]),
            "actions/runs/42/attempts/1/jobs?per_page=100": dict(total_count=len(self.jobs), jobs=self.jobs),
            f"actions/runs/42/artifacts?name=site-{sha}-1&per_page=100":
                dict(total_count=1, artifacts=[self.artifact]),
        }

    def gate(self):
        return decision(self.env, self.policy, self.responses.__getitem__, self.data, 100)

    def test_trusted_source_and_expiry(self):
        self.assertEqual(self.gate(), 119)
        for row, key, change in [
            (self.tree["tree"][0], "sha", "e" * 40),
            (self.source, "head_repository", dict(full_name="foreign/site")),
            (self.source, "run_attempt", 2),
            (self.latest, "run_attempt", 2),
            (self.jobs[0], "run_id", 41),
            (self.jobs[0], "run_attempt", 2),
            (self.jobs[0], "name", self.jobs[1]["name"]),
            (self.policy, "required", {"static-build": 60}),
            (self.env, "POLICY", self.env["GITHUB_SHA"]),
            (self.env, "GITHUB_EVENT_NAME", "workflow_dispatch"),
            (self.artifact, "expired", True),
            (self.artifact, "id", 92),
        ]:
            old = row[key]
            row[key] = change
            with self.subTest(key=key), self.assertRaises(ReleaseError):
                self.gate()
            row[key] = old

    def test_candidate_cannot_replace_visual_or_migration_checks(self):
        for path in ("ops/check_visual.py", "e2e/capture.ts", "e2e/visual.ts", "tooling/browser.mjs", "tooling/zoom.mjs",
                     "e2e/common.ts", "e2e/lab.spec.ts", "apps/api/test/migration.ts",
                     "apps/api/test/postgres.integration.test.ts", "apps/api/test/probes.integration.test.ts",
                     "packages/test-postgres/src/index.ts", "apps/web/src/navigation-lab.tsx",
                     "packages/motion/vite.config.ts", "apps/web/vite.config.ts"):
            entry = next(f for f in self.tree["tree"] if f["path"] == path)
            with self.subTest(path=path), patch.dict(entry, sha="9" * 40), self.assertRaises(ReleaseError):
                self.gate()

    def test_indirect_inputs_and_added_entry_cannot_self_approve(self):
        for path in ("tooling/additional-consumer.mjs", "packages/another/package.json",
                     "apps/api/scripts/indirect.ts", "packages/test-postgres/src/nested.ts",
                     "tests/new_fixture.py", ".github/actions/nested/action.yml"):
            entry = dict(path=path, type="blob", mode="100644", sha="7" * 40)
            self.tree["tree"].append(entry)
            with self.subTest(path=path), self.assertRaises(ReleaseError):
                self.gate()
            self.policy["workflowDigest"] = rules(self.tree, self.policy["protected"])
            self.assertEqual(self.gate(), 119)
            with patch.dict(entry, sha="8" * 40), self.assertRaises(ReleaseError):
                self.gate()

    def test_successful_job_requires_every_named_check_once(self):
        for job in self.jobs:
            steps = job["steps"]
            for modified in ([], steps + steps[:1]):
                with patch.dict(job, steps=modified), self.assertRaises(ReleaseError):
                    self.gate()
            for conclusion in ("failure", "cancelled", "skipped", "neutral"):
                with patch.dict(steps[0], conclusion=conclusion), self.assertRaises(ReleaseError):
                    self.gate()
        with patch.dict(self.source, id=43), self.assertRaises(ReleaseError):
            self.gate()

    def test_baseline_cannot_point_at_candidate(self):
        self.env["BASELINE"] = self.policy["contract"] = self.env["GITHUB_SHA"]
        with self.assertRaises(ReleaseError):
            self.gate()

"""真实隔离 Git 图与推送目标。用受控命令替身验证参数、执行顺序及失败传播。"""

import contextlib
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from ops import check_commit, check_integration as gate, check_push


ROOT = Path(__file__).resolve().parents[1]
DENIED = (ValueError, subprocess.CalledProcessError)
ZERO = "0" * 40


class IntegrationTests(unittest.TestCase):
    def setUp(self):
        tmp = self.enterContext(tempfile.TemporaryDirectory())
        self.root = Path(tmp)
        self.tools = self.root / "bin"
        self.tools.mkdir()
        self.log = self.tools / "calls"
        repo = self.root / "source"
        repo.mkdir()
        self.enterContext(contextlib.chdir(repo))
        self.enterContext(patch.dict(os.environ, {
            "PATH": f"{self.tools}{os.pathsep}{os.environ['PATH']}", "HOME": tmp,
            "GIT_CONFIG_NOSYSTEM": "1", "GIT_AUTHOR_NAME": "test", "GIT_COMMITTER_NAME": "test",
            "GIT_AUTHOR_EMAIL": "fixture@example.invalid", "GIT_COMMITTER_EMAIL": "fixture@example.invalid",
            "UNRELATED_PRIVATE_SETTING": "unused-sample",
        }, clear=True))
        self.messages = self.enterContext(contextlib.redirect_stdout(io.StringIO()))
        self.git("init", "-q", "--template=")
        self.write("site/index.html", "__COMMIT_SHA__ __SHORT_SHA__")
        self.base = self.snapshot()
        self.git("update-ref", "HEAD", self.base)
        self.enterContext(patch.object(check_commit, "LEGACY_TITLES", self.base))
        self.enterContext(patch.object(check_push, "STATIC_BASE", self.base))
        self.enterContext(patch.object(check_push, "LAYERED_BASE", self.base))
        self.write(".nvmrc", "24.19.0")
        self.write(".node-version", "24.19.0")
        self.write("pnpm-workspace.yaml", "packages: [apps/*]")
        self.write("pnpm-lock.yaml", "lockfileVersion: '9.0'")
        self.manifest()
        self.write(gate.CONTRACT, "{}")
        self.write("apps/api/prisma/schema.prisma", 'datasource db { provider = "postgresql" }')
        self.write(gate.MIGRATIONS + "/migration_lock.toml", 'provider = "postgresql"')
        self.first = self.snapshot(self.base)
        self.later = self.snapshot(self.first)
        self.launcher("node", "echo v24.19.0")
        self.launcher("pnpm", """set -eu
tools=$(dirname "$0")
test -z "${UNRELATED_PRIVATE_SETTING:-}"
test "$(git rev-parse HEAD)" = "$GITHUB_SHA"
test -z "$(git remote)"
test ! -f .git/objects/info/alternates
test -z "${GIT_ALTERNATE_OBJECT_DIRECTORIES:-}"
if test "${5:-}" = --reporter=json; then
  case "$4" in
    test) suite=api.test.ts ;;
    test:integration) suite=postgres.integration.test.ts ;;
    test:upgrade)
      suite=upgrade.integration.test.ts
      test ! -f empty-upgrade || exit 0
      ;;
  esac
  status=passed
  if test -f skipped; then status=pending; fi
  {
    printf '{"success":true,"testResults":[{"name":"%s/apps/api/test/%s","assertionResults":[{"status":"%s"}]}' "$PWD" "$suite" "$status"
    if test "$4" = test:integration && test ! -f missing-probes; then
      if test -f skipped-probes; then status=pending; fi
      printf ',{"name":"%s/apps/api/test/probes.integration.test.ts","assertionResults":[{"status":"%s"}]}' "$PWD" "$status"
    fi
    printf ']}'
  } > "${6#--outputFile=}"
  set -- "$1" "$2" "$3" "$4"
fi
echo "$*|${REVIEWED_CONTRACT_SHA:-}|$GITHUB_SHA" >> "$tools/calls"
case "$1" in
  --version) echo 10.26.2 ;;
  install) test "$*" = "install --frozen-lockfile --ignore-scripts"; touch installed ;;
  generate) test -f installed; touch generated ;;
  --filter) test -f generated; test "$2" = '@vector-lab/api'; test "$3" = --fail-if-no-match ;;
  typecheck|check:boundaries) test -f generated ;;
  *) exit 1 ;;
esac
if test -f fail && grep -Fqx -- "$*" fail; then echo "fixture-private" >&2; exit 1; fi
if test "$1" = generate && test -f change-head; then git update-ref HEAD "$(git rev-parse HEAD^)"; fi
if test "$1" = generate && test -f overwrite; then echo drift > apps/api/openapi.json; fi
""")

    @staticmethod
    def git(*args):
        return subprocess.check_output(["git", *args], text=True).strip()

    @staticmethod
    def write(name, data):
        path = Path(name)
        path.parent.mkdir(exist_ok=True, parents=True)
        path.write_text(data)

    def launcher(self, name, script):
        tool = self.tools / name
        tool.write_text("#!/bin/sh\n" + script + "\n")
        tool.chmod(0o755)

    def manifest(self, boundaries=True):
        scripts = {"generate": "generate", "typecheck": "typecheck"}
        if boundaries:
            scripts["check:boundaries"] = "boundaries"
        self.write("package.json", json.dumps({"packageManager": "pnpm@10.26.2", "scripts": scripts}))

    def snapshot(self, *parents):
        self.git("add", "-A")
        args = [arg for sha in parents for arg in ("-p", sha)]
        return self.git("commit-tree", self.git("write-tree"), *args, "-m", "测试：隔离候选")

    def invoke(self, *args, reviewed=""):
        return subprocess.run([sys.executable, "-B", "-m", "ops.check_integration", *args],
                              env=dict(os.environ, PYTHONPATH=str(ROOT), REVIEWED_CONTRACT_SHA=reviewed),
                              capture_output=True, text=True)

    def calls(self):
        return [line.split("|") for line in self.log.read_text().splitlines()]

    def test_cli_first_dev_only_and_no_worktree_or_index_fallback(self):
        self.write("overwrite", "not in candidate")
        self.write(gate.CONTRACT, "staged")
        self.git("add", gate.CONTRACT)
        self.write(gate.CONTRACT, "unstaged")
        before = self.git("write-tree")
        args = ("--candidate", self.first, "--branch")
        result = self.invoke(*args, "dev")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("尚无", result.stdout)
        self.assertEqual([call[0].split()[-1] for call in self.calls()],
                         ["--version", "--ignore-scripts", "generate", "contract:check", "test", "test:integration"])
        self.assertTrue(all(not reviewed and sha == self.first for _, reviewed, sha in self.calls()))
        self.assertNotEqual(self.invoke(*args, "main").returncode, 0)
        self.assertNotEqual(self.invoke("--branch", "dev", "--candidate", self.later).returncode, 0)
        self.assertEqual(self.git("rev-parse", "HEAD"), self.base)
        self.assertEqual(self.git("write-tree"), before)
        self.assertEqual(Path(gate.CONTRACT).read_text(), "unstaged")

    def test_reviewed_second_parent_after_removal_is_used_for_both_checks(self):
        for file in gate.BASE_FILES:
            Path(file).unlink()
        removed = self.snapshot(self.first)
        self.git("restore", "--source", self.first, "--", "apps")
        merged = self.snapshot(self.base, removed)
        with self.assertRaises(DENIED):
            gate.check("dev", merged, "")
        gate.check("main", merged, self.first)
        reviewed = [(command, sha) for command, sha, _ in self.calls() if sha]
        self.assertEqual(reviewed, [
            (f"--filter @vector-lab/api --fail-if-no-match contract:compat {self.first}", self.first),
            ("--filter @vector-lab/api --fail-if-no-match test:upgrade", self.first),
        ])
        self.assertIn("带数据", self.messages.getvalue())
        self.assertIn("实际迁移升级", self.messages.getvalue())

    def test_contract_and_migrations_cannot_come_from_different_parents(self):
        for file in gate.BASE_FILES:
            Path(file).unlink()
        self.write(gate.CONTRACT, "{}")
        only_contract = self.snapshot(self.base)
        Path(gate.CONTRACT).unlink()
        self.git("restore", "--source", self.first, "--", "apps/api/prisma")
        only_migration = self.snapshot(self.base)
        self.write(gate.CONTRACT, "{}")
        for parents in [(self.base, only_contract), (self.base, only_migration), (only_contract, only_migration)]:
            merged = self.snapshot(*parents)
            for reviewed in ("", only_contract, only_migration):
                with self.subTest(parents=parents, reviewed=reviewed), self.assertRaises(DENIED):
                    gate.check("dev", merged, reviewed)
        self.assertFalse(self.log.exists())

    def test_reject_incomplete_history_and_unverifiable_inputs(self):
        other = self.snapshot()
        for sha, reviewed in [(self.first[:12], ""), (self.first, ZERO), (self.later, self.first[:10]),
                              (self.later, self.later), (self.later, other), (self.git("write-tree"), "")]:
            with self.subTest(sha=sha, reviewed=reviewed), self.assertRaises(DENIED):
                gate.check("dev", sha, reviewed)
        self.write(".git/shallow", self.base + "\n")
        with self.assertRaises(DENIED):
            gate.check("dev", self.first, "")
        Path(".git/shallow").unlink()
        self.git("replace", "--graft", self.later, self.base)
        with self.assertRaises(DENIED):
            gate.check("dev", self.later, "")
        (Path(".git/objects") / self.first[:2] / self.first[2:]).unlink()
        with self.assertRaises(DENIED):
            gate.check("dev", self.later, "")
        self.assertFalse(self.log.exists())

    def test_generation_cannot_change_candidate_head_or_tracked_snapshot(self):
        for marker in ("change-head", "overwrite"):
            self.write(marker, "fixture")
            sha = self.snapshot(self.first)
            with self.subTest(marker=marker), self.assertRaises(DENIED):
                gate.check("main", sha, self.first)
            self.assertEqual(self.calls()[-1][0], "generate")
            Path(marker).unlink()
        self.assertEqual(self.git("rev-parse", "HEAD"), self.base)

    def test_failed_check_stops_without_leaking_output(self):
        for command in ("generate", "contract:check", f"contract:compat {self.first}", "test", "test:integration",
                        "test:upgrade"):
            expected = command if command == "generate" else f"--filter @vector-lab/api --fail-if-no-match {command}"
            self.write("fail", expected + "\n")
            sha = self.snapshot(self.first)
            result = self.invoke("--branch", "dev", "--candidate", sha, reviewed=self.first)
            with self.subTest(command=command):
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(self.calls()[-1][0], expected)
                self.assertNotIn("fixture-private", result.stdout + result.stderr)
                self.assertNotIn("实际迁移升级验证通过", result.stdout)

    def test_empty_upgrade_or_skipped_test_cannot_prove_success(self):
        for marker in ("empty-upgrade", "skipped", "missing-probes", "skipped-probes"):
            self.write(marker, "fixture")
            with self.subTest(marker=marker), self.assertRaises(DENIED):
                gate.check("main", self.snapshot(self.first), self.first)
            Path(marker).unlink()

    @staticmethod
    def update(sha, destination):
        return f"refs/heads/other {sha} refs/{destination} {ZERO}\n".encode()

    def test_push_uses_actual_destinations_and_checks_a_shared_candidate_once(self):
        self.git("tag", "-a", "fixture", self.later, "-m", "测试：隔离标签")
        tag = self.git("rev-parse", "fixture")
        lines = [self.update(self.base, "heads/main"), self.update(tag, "tags/fixture"),
                 self.update(self.later, "heads/dev"), self.update(self.later, "heads/main")]
        with patch.dict(os.environ, REVIEWED_CONTRACT_SHA=self.first):
            check_push.check(lines)
        commands = [call[0].split()[-1] for call in self.calls()]
        self.assertEqual(commands.count("generate"), 1)
        self.assertEqual(commands.count("test:upgrade"), 1)
        self.assertEqual(commands[-2:], ["typecheck", "check:boundaries"])
        self.assertIn("dev,main", self.messages.getvalue())
        with self.assertRaises(DENIED):
            check_push.check([self.update(self.first, "heads/dev"), self.update(self.first, "heads/main")])

    def test_push_preserves_older_typechecks_and_requires_new_boundary_entry(self):
        self.manifest(False)
        older = self.snapshot(self.base)
        missing = self.snapshot(older)
        self.manifest()
        later = self.snapshot(older)
        with patch.object(check_push, "LAYERED_BASE", older):
            check_push.check([self.update(older, "tags/main"), self.update(later, "heads/other")])
            calls = self.calls()
            self.assertEqual([sha for cmd, _, sha in calls if cmd == "check:boundaries"], [later])
            self.assertCountEqual([sha for cmd, _, sha in calls if cmd == "typecheck"], [older, later])
            self.assertFalse(any("test:integration" in cmd for cmd, _, _ in calls))
            with self.assertRaises(DENIED):
                check_push.check([self.update(missing, "tags/dev")])
            self.write("fail", "check:boundaries\n")
            with self.assertRaises(DENIED):
                check_push.check([self.update(older, "heads/other"), self.update(self.snapshot(later), "tags/bad")])
        with patch.object(check_push, "LAYERED_BASE", ZERO), self.assertRaises(DENIED):
            check_push.check([self.update(later, "tags/other")])

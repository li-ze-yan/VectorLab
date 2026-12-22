"""由临时仓库内的真实 Git 提交和合并触发钩子，故障注入只替换工具命令。"""

import contextlib
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch


ROOT = Path(__file__).resolve().parents[1]


class IndexTests(unittest.TestCase):
    def setUp(self):
        tmp = Path(self.enterContext(tempfile.TemporaryDirectory()))
        repo = tmp / "repo"
        repo.mkdir()
        self.enterContext(contextlib.chdir(repo))
        self.enterContext(patch.dict(os.environ, {
            "HOME": str(tmp), "PATH": str(tmp) + os.pathsep + os.environ["PATH"], "GIT_CONFIG_NOSYSTEM": "1",
            "GIT_AUTHOR_NAME": "test", "GIT_AUTHOR_EMAIL": "fixture@example.invalid",
            "GIT_COMMITTER_NAME": "test", "GIT_COMMITTER_EMAIL": "fixture@example.invalid",
        }, clear=True))
        self.git("init", "-q", "--template=", "-b", "fixture")
        for name in ("ops", ".husky"):
            Path(name).symlink_to(ROOT / name)
        Path(".git/hooks").mkdir()
        for name in ("pre-commit", "pre-merge-commit"):
            path = Path(".git/hooks") / name
            path.write_text(f'#!/bin/sh\necho {name} >> "$HOME/hooks"\nexec sh .husky/{name}\n')
            path.chmod(0o755)
        self.hooks = tmp / "hooks"
        for name in (".nvmrc", ".node-version"):
            self.stage(name, (ROOT / name).read_text())
        self.stage("package.json", json.dumps({"packageManager": "pnpm@10.26.2",
                                                "scripts": {"check:boundaries": "fixture", "generate": "fixture"}}))
        self.stage("pnpm-workspace.yaml", "packages: []")
        self.stage("pnpm-lock.yaml", "frozen")
        self.stage("lint-staged.config.mjs", "registered")
        self.stage("consumer", "unchanged")
        self.stage("config", "valid")
        self.stage("plugin", "present")
        self.first = self.snapshot()
        self.git("update-ref", "HEAD", self.first)
        tool = tmp / "pnpm"
        tool.write_text("""#!/bin/sh
set -eu
case "$1" in
  --version) echo 10.26.2 ;;
  install)
    test "$*" = 'install --frozen-lockfile --ignore-scripts'
    test "$(cat pnpm-lock.yaml)" = frozen
    mkdir node_modules
    ;;
  generate)
    test -d node_modules
    touch prepared
    if test -f alter-generated; then echo changed > config; fi
    ;;
  exec)
    test "$*" = 'exec lint-staged --config lint-staged.config.mjs --concurrent false --no-stash'
    test -f prepared
    test -d node_modules && test "$(cat lint-staged.config.mjs)" = registered || exit 1
    if test -f sample; then
      case "$(cat sample)" in
        format) echo formatted > sample; git add sample ;;
        break) echo forbidden > sample; git add sample ;;
        inject) echo extra > injected; git add injected ;;
        private) echo private-fixture > sample; git add sample ;;
      esac
    fi
    touch unstaged-output
    ;;
  check:boundaries)
    test -d node_modules
    test ! -e unstaged-output
    test "$(cat plugin)" = present
    test "$(cat config)" = valid
    test "$(cat consumer)" = unchanged
    test ! -f sample || test "$(cat sample)" != forbidden || exit 1
    if test -f mutate; then echo changed > config; fi
    ;;
  *) exit 1 ;;
esac
""")
        tool.chmod(0o755)

    @staticmethod
    def git(*args, ok=True):
        result = subprocess.run(["git", *args], text=True, capture_output=True)
        if (result.returncode == 0) != ok:
            raise AssertionError(f"Git {args[0]} 结果不符，状态码 {result.returncode}，{result.stderr}")
        return result.stdout.strip()

    def stage(self, name, value):
        Path(name).write_text(value)
        self.git("add", name)

    def snapshot(self, *parents):
        args = [arg for sha in parents for arg in ("-p", sha)]
        return self.git("commit-tree", self.git("write-tree"), *args, "-m", "测试：隔离提交")

    def commit(self, ok=True):
        self.git("commit", "-qm", "测试：验证最终索引", ok=ok)

    def test_staged_config_and_source_win_in_both_directions(self):
        self.stage("sample", "forbidden")
        Path("sample").write_text("allowed")
        self.commit(False)
        self.assertEqual(self.git("show", ":sample"), "forbidden")
        self.assertEqual(Path("sample").read_text(), "allowed")
        self.stage("sample", "format")
        self.stage("lint-staged.config.mjs", "invalid")
        Path("lint-staged.config.mjs").write_text("registered")
        self.commit(False)
        self.assertEqual(self.git("rev-parse", "HEAD"), self.first)
        self.stage("lint-staged.config.mjs", "registered")
        Path("lint-staged.config.mjs").write_text("invalid")
        Path("sample").write_text("forbidden")
        self.commit()
        self.assertEqual(self.git("show", "HEAD:sample"), "formatted")
        self.assertEqual(Path("sample").read_text(), "forbidden")
        self.assertEqual(Path("lint-staged.config.mjs").read_text(), "invalid")
        self.assertEqual(self.hooks.read_text().splitlines(), ["pre-commit"] * 3)

    def test_only_metadata_or_missing_dependencies_and_validator_writes_block(self):
        for name, value in (("config", "invalid"), ("pnpm-lock.yaml", "mismatch"),
                            ("mutate", "1"), ("alter-generated", "1")):
            with self.subTest(name=name):
                self.stage(name, value)
                self.commit(False)
                self.assertEqual(self.git("rev-parse", "HEAD"), self.first)
                self.git("restore", "--source=HEAD", "--staged", "--worktree", "--", name)
        self.git("rm", "-q", "plugin")
        self.commit(False)
        self.assertEqual(self.git("rev-parse", "HEAD"), self.first)
        self.stage("plugin", "present")
        self.stage("sample", "format")
        self.commit()
        self.assertEqual(Path("sample").read_text(), "formatted\n")

    def test_post_format_checks_preserve_original_index_on_failure(self):
        Path(".local").mkdir()
        Path(".local/deny.txt").write_text("private-fixture\n")
        for value in ("break", "inject", "private"):
            with self.subTest(value=value):
                self.stage("sample", value)
                tree = self.git("write-tree")
                self.commit(False)
                self.assertEqual(self.git("write-tree"), tree)
                self.assertEqual(self.git("rev-parse", "HEAD"), self.first)
                self.assertFalse(Path("injected").exists())

    def test_real_merge_and_manual_conflict_resolution_use_same_gate(self):
        self.stage("sample", "forbidden")
        other = self.snapshot(self.first)
        self.git("restore", "--source=HEAD", "--staged", "--worktree", "--", "sample")
        self.stage("local", "only here")
        self.commit()
        before = self.git("rev-parse", "HEAD")
        self.git("merge", "-m", "合并：验证隔离拦截", other, ok=False)
        self.assertEqual(self.git("rev-parse", "HEAD"), before)
        self.assertEqual(self.hooks.read_text().splitlines()[-1], "pre-merge-commit")
        self.stage("sample", "allowed")
        self.commit()
        self.assertEqual(self.git("rev-parse", "HEAD^2"), other)

        self.stage("sample", "other")
        conflict = self.snapshot(other)
        self.git("restore", "--source=HEAD", "--staged", "--worktree", "--", "sample")
        before = self.git("rev-parse", "HEAD")
        self.git("merge", "-m", "合并：手动处理冲突", conflict, ok=False)
        self.assertTrue(self.git("ls-files", "-u"))
        self.stage("sample", "forbidden")
        self.commit(False)
        self.assertEqual(self.git("rev-parse", "HEAD"), before)
        self.assertEqual(self.hooks.read_text().splitlines()[-1], "pre-commit")
        self.stage("sample", "resolved")
        self.commit()
        self.assertEqual(self.git("rev-parse", "HEAD^2"), conflict)

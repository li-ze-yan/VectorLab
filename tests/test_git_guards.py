"""Git fixtures live in disposable repositories, including their index and object database."""

import contextlib
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from ops import check_commit, check_privacy, check_push


ROOT = Path(__file__).resolve().parents[1]
ZERO = "0" * 40


class GuardTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.enterContext(contextlib.chdir(tmp.name))
        self.enterContext(patch.dict(os.environ, {
            "HOME": tmp.name, "PATH": os.environ["PATH"], "GIT_CONFIG_NOSYSTEM": "1",
            "GIT_AUTHOR_NAME": "test", "GIT_AUTHOR_EMAIL": "fixture@example.invalid",
            "GIT_COMMITTER_NAME": "test", "GIT_COMMITTER_EMAIL": "fixture@example.invalid",
        }, clear=True))
        self.errors = self.enterContext(contextlib.redirect_stderr(io.StringIO()))
        self.enterContext(contextlib.redirect_stdout(io.StringIO()))
        self.git("init", "-q", "-b", "fixture")
        Path("site").mkdir()
        Path("site/index.html").write_text("旧静态页 __COMMIT_SHA__ __SHORT_SHA__")
        self.git("add", "site")
        self.root = self.snapshot("中文说明")
        self.base = self.snapshot("中文说明", self.root)
        self.git("update-ref", "HEAD", self.base)
        self.enterContext(patch.object(check_commit, "LEGACY_TITLES", self.base))
        self.enterContext(patch.object(check_push, "STATIC_BASE", self.base))
        self.enterContext(patch.object(check_push, "LAYERED_BASE", self.base))

    @staticmethod
    def git(*args, data=None):
        return subprocess.check_output(["git", *args], input=data).decode().strip()

    def snapshot(self, message, *parents):
        args = [arg for sha in parents for arg in ("-p", sha)]
        return self.git("commit-tree", self.git("write-tree"), *args, "-m", message)

    def test_ci_without_baseline_only_allows_first_introduction_on_dev(self):
        # 使用实际工作流步骤，只运行 Git 历史判断，替换安装和生成命令。
        script = subprocess.check_output([
            "node", "--input-type=module", "-e",
            """import { parse } from 'yaml'
               import { readFileSync } from 'node:fs'
               const flow = parse(readFileSync('.github/workflows/check-dev.yml', 'utf8'))
               const step = flow.jobs.compatibility.steps.find(step => step.run?.includes('contract:compat'))
               process.stdout.write(step.run)""",
        ], cwd=ROOT, text=True)
        stub = 'corepack() { :; }\npnpm() { [[ "$1" == install || "$1" == generate ]]; }\n'

        def run(sha, branch="dev"):
            env = dict(os.environ, BASELINE="", GITHUB_REF=f"refs/heads/{branch}", GITHUB_SHA=sha)
            return subprocess.run(["bash", "-c", stub + script], env=env, capture_output=True, text=True)

        contract = Path("apps/api/openapi.json")
        contract.parent.mkdir(parents=True)
        contract.write_text("{}")
        self.git("add", contract)
        first = self.snapshot("新增：引入契约", self.base)
        initial = run(first)
        self.assertEqual(initial.returncode, 0, initial.stderr)
        self.assertIn("::warning::", initial.stdout)
        self.assertNotEqual(run(first, "main").returncode, 0)
        later = self.snapshot("文档：更新说明", first)
        self.git("rm", "-f", contract)

        # 第一父提交从未有过迁移，第二父提交已删除迁移，合并后的树也不包含迁移。
        migration = Path("apps/api/prisma/migrations/example/migration.sql")
        migration.parent.mkdir(parents=True)
        migration.write_text("SELECT 1;")
        self.git("add", migration)
        introduced = self.snapshot("新增：引入迁移", self.root)
        self.git("rm", "-f", migration)
        removed = self.snapshot("测试：移除迁移样例", introduced)
        merged = self.snapshot("合并：检查旁支历史", self.base, removed)
        for sha in (later, merged):
            result = run(sha)
            self.assertEqual(result.returncode, 1)
            self.assertIn("::error::", result.stdout)
        Path(".git/shallow").write_text(self.base + "\n")
        self.assertNotEqual(run(first).returncode, 0)

    @staticmethod
    def update(sha, source="refs/heads/fixture", dest="refs/heads/fixture"):
        return f"{source} {sha} {dest} {ZERO}\n".encode()

    def test_staged_bytes_rename_delete_force_and_disk_divergence(self):
        Path(".gitignore").write_text("*.zip\n")
        archive = Path("fixture.zip")
        for size, expected in [(4_999_999, 0), (5_000_000, 1), (5_000_001, 1)]:
            archive.write_bytes(b"\0" * size)
            self.git("add", "-f", archive)
            archive.write_bytes(b"tiny")
            self.assertEqual(check_privacy.check(["--staged"]), expected)
        self.git("update-ref", "HEAD", self.snapshot("测试：二进制样例", self.base))
        self.git("mv", archive, "renamed.bin")
        self.assertEqual(check_privacy.check(["--staged"]), 1)
        self.git("rm", "--cached", "-f", "renamed.bin")
        self.assertEqual(check_privacy.check(["--staged"]), 0)

    def test_pre_commit_and_merge_recheck_index_after_formatting(self):
        # Real hooks, fake formatter: cross the limit without touching the working file.
        self.hook_workspace()
        formatter = Path("pnpm")
        formatter.write_text(
            "#!/bin/sh\nset -eu\ncase $1 in --version) echo 10.26.2; exit;; install|generate) exit 0;; esac\n"
            "oid=$(head -c 5000000 /dev/zero | git hash-object -w --stdin)\n"
            "git update-index --add --cacheinfo 100644,$oid,sample.txt\n"
        )
        formatter.chmod(0o755)
        Path("sample.txt").write_text("暂存")
        self.git("add", "sample.txt")
        Path("sample.txt").write_text("未暂存")
        for name in ("pre-commit", "pre-merge-commit"):
            result = subprocess.run(["sh", f".husky/{name}"], capture_output=True,
                                    env=dict(os.environ, PATH=f"{Path.cwd()}:{os.environ['PATH']}"))
            self.assertNotEqual(result.returncode, 0)
            self.assertIn(b"5,000,000", result.stderr)
            self.assertEqual(self.git("show", ":sample.txt"), "暂存")
            self.assertEqual(Path("sample.txt").read_text(), "未暂存")

    def test_title_cutoff_is_ancestry_and_target_not_current_head(self):
        self.assertEqual(check_commit.check_history(self.base), 0)
        self.assertEqual(check_commit.check_history(self.root), 0)
        branch = self.snapshot("不带类型", self.root)
        self.assertEqual(check_commit.check_history(branch), 1)
        self.assertEqual(check_commit.check_history(self.snapshot("中文说明", self.base)), 1)
        self.assertEqual(check_commit.check_history(self.snapshot("合并：整合变更", self.base, branch)), 1)
        with patch.object(check_commit, "LEGACY_TITLES", ZERO):
            self.assertNotEqual(check_commit.main(["--all"]), 0)
        Path(".git/shallow").write_text(self.root + "\n")
        self.assertNotEqual(check_commit.check_history(self.base), 0)

    def hook_workspace(self):
        for item in [".husky", "ops"]:
            Path(item).symlink_to(ROOT / item)
        for name in (".node-version", ".nvmrc", "lint-staged.config.mjs"):
            shutil.copyfile(ROOT / name, name)
        Path("package.json").write_text(json.dumps({
            "packageManager": "pnpm@10.26.2", "scripts": {"check:boundaries": "fixture", "generate": "fixture"},
        }))
        Path("pnpm-workspace.yaml").write_text("packages: []\n")
        Path("pnpm-lock.yaml").write_text("lockfileVersion: '9.0'\n")
        self.git("add", ".node-version", ".nvmrc", "lint-staged.config.mjs",
                 "package.json", "pnpm-workspace.yaml", "pnpm-lock.yaml")
        self.git("update-ref", "HEAD", self.snapshot("测试：准备隔离检查工具", self.base))

    def lint_environment(self):
        # Local executables only. Keep the fixture independent of Corepack's shared cache.
        tools = ROOT / "node_modules/.bin"
        if not (tools / "lint-staged").is_file():
            self.skipTest("此测试须先在工作区冻结安装依赖")
        self.hook_workspace()
        launcher = Path("pnpm")
        launcher.write_text(f'#!/bin/sh\nexport PATH="{tools}:$PATH"\n'
                            'case $1 in --version) echo 10.26.2;; install|generate|check:boundaries) exit 0;; '
                            'exec) shift; exec "$@";; *) exit 1;; esac\n')
        launcher.chmod(0o755)
        return dict(os.environ, PATH=f"{Path.cwd()}:{tools}:{os.environ['PATH']}")

    def test_lint_staged_preserves_partially_staged_markdown(self):
        env = self.lint_environment()
        sample = Path("example.md")
        contents = "#       测试\n\n- 甲\n- 乙\n- 丙\n- 丁\n- 戊\n\n已暂存\n"
        sample.write_text(contents)
        self.git("add", sample)
        sample.write_text(contents.replace("已暂存", "未暂存"))
        result = subprocess.run(["sh", ".husky/pre-commit"], capture_output=True, env=env)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        staged = self.git("show", ":example.md")
        self.assertTrue(staged.startswith("# 测试\n"))
        self.assertTrue(staged.endswith("已暂存"))
        self.assertTrue(sample.read_text().strip().endswith("未暂存"))

    def test_mixed_generated_and_source_paths_keep_real_warnings_fatal(self):
        env = self.lint_environment()
        shutil.copyfile(ROOT / ".prettierignore", ".prettierignore")
        Path("eslint.config.mjs").write_text(
            f"import config from '{(ROOT / 'eslint.config.mjs').as_uri()}'\n"
            "export default [...config, {rules:{'no-debugger':'warn'}}]\n"
        )
        generated = Path("packages/api-client/src/generated/index.ts")
        hidden = Path(".cache/fixture.cjs")
        changelog = Path(".changeset/changelog.cjs")
        source = Path("sample.mjs")
        for item in (generated, hidden):
            item.parent.mkdir(parents=True)
            item.write_text("debugger;\n")
        changelog.parent.mkdir()
        changelog.write_text("module.exports = {};\n")
        source.write_text("export const example = true;\n")
        self.git("add", source, hidden, generated, changelog, ".prettierignore", "eslint.config.mjs")
        hook = ["sh", ".husky/pre-commit"]
        result = subprocess.run(hook, capture_output=True, env=env)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        for item in (source, changelog):
            with self.subTest(item=item):
                valid = item.read_bytes()
                item.write_text("debugger;\n")
                self.git("add", item)
                result = subprocess.run(hook, capture_output=True, env=env)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(b"no-debugger", result.stdout + result.stderr)
                item.write_bytes(valid)
                self.git("add", item)

    def test_sensitive_refs_and_nested_tags_are_checked_even_for_same_commit(self):
        term = "test-sensitive-marker"
        self.enterContext(patch.object(check_privacy, "local_terms", return_value=[term.encode()]))
        for source, dest in [(term, "ok"), ("ok", term), ("(delete)", term)]:
            oid = ZERO if source == "(delete)" else self.base
            with self.assertRaises(ValueError):
                check_push.check([self.update(oid, source, dest)])
        check_push.check([self.update(ZERO, "(delete)")])
        self.git("tag", "lightweight", self.base)
        check_push.check([self.update(self.git("rev-parse", "lightweight"), "refs/tags/lightweight",
                                      "refs/tags/renamed")])
        self.git("tag", "-a", term, self.base, "-m", "普通标签")
        with patch.dict(os.environ, {"GIT_COMMITTER_NAME": term}):
            self.git("tag", "-a", "metadata", self.base, "-m", "普通标签")
        for name in [term, "metadata"]:
            with self.subTest(name=name), self.assertRaises(ValueError):
                check_push.check([self.update(self.git("rev-parse", name), "refs/tags/alias")])
        self.git("tag", "-a", "inner", self.base, "-m", term)
        self.git("-c", "advice.nestedTag=false", "tag", "-a", "outer", "inner", "-m", "普通标签")
        with self.assertRaises(ValueError):
            check_push.check([self.update(self.base), self.update(self.git("rev-parse", "outer"))])
        with self.assertRaises(ValueError):
            check_push.check([self.update(self.git("write-tree"))])
        with self.assertRaises(subprocess.CalledProcessError):
            check_push.check([self.update("1" * 40)])
        self.assertNotIn(term, self.errors.getvalue())

    def test_removed_large_file_still_fails_history(self):
        Path("large").write_bytes(b"\0" * 5_000_000)
        self.git("add", "large")
        oversized = self.snapshot("测试：加入样例", self.base)
        self.git("rm", "-f", "large")
        with self.assertRaises(ValueError):
            check_push.check([self.update(self.snapshot("测试：删除样例", oversized))])
        self.assertIn("5,000,000", self.errors.getvalue())

    def test_workspace_boundary_and_duplicate_targets(self):
        newer = self.snapshot("文档：更新说明", self.base)
        with patch.object(check_push, "verify_types") as verify:
            check_push.check([self.update(self.base), self.update(newer), self.update(newer)])
            verify.assert_called_once_with(newer, set())
        with patch.object(check_push, "STATIC_BASE", ZERO):
            with self.assertRaises(subprocess.CalledProcessError):
                check_push.check([self.update(self.base)])

    def test_isolated_checkout_missing_lockfile_and_uncommitted_fix(self):
        Path(".node-version").write_text("24.19.0")
        Path(".nvmrc").write_text("24.19.0")
        Path("package.json").write_text(json.dumps({
            "packageManager": "pnpm@10.26.2", "scripts": {"generate": "x", "typecheck": "x"},
        }))
        Path("pnpm-workspace.yaml").write_text("packages: []")
        self.git("add", ".")
        with self.assertRaises(ValueError):
            check_push.check([self.update(self.snapshot("测试：缺锁文件", self.base))])
        Path("pnpm-lock.yaml").write_text("lockfileVersion: '9.0'")
        Path("bug").write_bytes(b"target-error\n")
        self.git("add", ".")
        broken = self.snapshot("测试：目标类型异常", self.base)
        Path("bug").unlink()
        # 两种改动都会使依赖当前检出的 checkout-index 改写目标字节。
        Path(".gitattributes").write_text("bug text eol=crlf\n")
        Path(".git/info/attributes").write_text("bug text eol=crlf\n")
        tool = Path("bin")
        tool.mkdir()
        for name, script in {
            "node": "echo v24.19.0",
            "pnpm": ('case $1 in --version) echo 10.26.2;; '
                     'install) test "$*" = "install --frozen-lockfile --ignore-scripts" && touch prepared;; '
                     'generate) test -f prepared && touch generated;; '
                     'typecheck) test -f generated && ! printf "target-error\\n" | cmp -s - bug;; esac'),
        }.items():
            (tool / name).write_text("#!/bin/sh\n" + script + "\n")
            (tool / name).chmod(0o755)
        os.environ["PATH"] = str(tool.resolve()) + ":" + os.environ["PATH"]
        with self.assertRaises(subprocess.CalledProcessError) as error:
            check_push.check([self.update(self.base), self.update(broken)])
        self.assertEqual(error.exception.cmd, ("pnpm", "typecheck"))
        self.assertFalse(Path("bug").exists())

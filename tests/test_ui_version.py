"""版本演练只使用隔离副本，受审来源与兼容性等级由门禁另行指定。"""

from dataclasses import replace
from pathlib import Path
import json
import os
import shutil
import subprocess
import tempfile
import unittest

from ops.check_ui_version import check, increment, snapshot, verify


class VersionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        temporary = tempfile.TemporaryDirectory()
        cls.addClassCleanup(temporary.cleanup)
        root = Path(temporary.name)
        ui = root / "packages/ui"
        (ui / "dist").mkdir(parents=True)
        for name in ("README.md", "package.json", "CHANGELOG.md"):
            shutil.copyfile(Path("packages/ui") / name, ui / name)
        original = json.loads((ui / "package.json").read_text())
        original["devDependencies"] = {k: v for k, v in original["devDependencies"].items()
                                       if k not in {"@vector-lab/motion", "@vector-lab/typescript-config", "@types/node", "vitest"}}
        (ui / "package.json").write_text(json.dumps(original))
        (ui / "dist/index.js").write_text("export const Button = 1")
        (ui / "dist/index.d.ts").write_text("export declare const Button: number")
        (root / "package.json").write_text('{"name":"fixture","private":true}')
        (root / "pnpm-lock.yaml").write_text("lockfileVersion: '9.0'\n")
        (root / "pnpm-workspace.yaml").write_text("packages: [apps/*, packages/*]\n")
        for app in ("api", "web"):
            folder = root / "apps" / app
            folder.mkdir(parents=True)
            (folder / "package.json").write_text(json.dumps({
                "name": "@vector-lab/" + app, "private": True, "version": "0.1.0"}))
        records = root / ".changeset"
        records.mkdir()
        for name in ("config.json", "changelog.cjs"):
            shutil.copyfile(Path(".changeset") / name, records / name)
        cls.base = snapshot(root)
        (ui / "dist/index.d.ts").write_text("export declare const Button: 1")
        (records / "fixture.md").write_text("---\n'@vector-lab/ui': patch\n---\n\n修正按钮类型。\n")
        cls.pending = snapshot(root)
        # 运行真实 Changesets，清单仅在临时目录内使用，版本后的冻结安装另由集成入口执行。
        subprocess.run([str(Path("node_modules/.bin/changeset").resolve()), "version"], cwd=root,
                       capture_output=True, check=True, env=dict(os.environ, HUSKY="0"), timeout=30)
        log = ui / "CHANGELOG.md"
        log.write_text(log.read_text().replace("### Patch Changes", "### 问题修复"))
        cls.replayed = snapshot(root)
        cls.root = root

    def test_pending_then_consumed_without_duplicate_changeset(self):
        self.assertEqual(verify(self.base, self.pending, self.replayed, "patch"), "pending")
        self.assertEqual(verify(self.base, self.pending, self.replayed, "patch", self.replayed), "consumed")
        self.assertEqual(verify(self.base, self.base, None, "none"), "unchanged")
        self.assertEqual(increment("1.2.3", "minor"), "1.3.0")
        self.assertEqual(increment("1.2.3", "major"), "2.0.0")

    def test_missing_baseline_mismatched_impact_and_private_log(self):
        with self.assertRaises(ValueError):
            check("a" * 40, "a" * 40, None, "patch")
        for pending, replay, impact in [
            (replace(self.pending, pending={}), None, "patch"),
            (self.pending, self.replayed, "minor"),
            (self.pending, self.replayed, "major"),
            (self.pending, replace(self.replayed, log=self.replayed.log + "@vector-lab/motion"), "patch"),
            (self.pending, replace(self.replayed, pending=self.pending.pending), "patch"),
            (self.pending, replace(self.replayed, version="2.0.0"), "patch"),
            (self.pending, replace(self.replayed, delivery=self.base.delivery), "patch"),
            (replace(self.pending, delivery=self.base.delivery), self.replayed, "patch"),
        ]:
            with self.subTest(impact=impact), self.assertRaises(ValueError):
                verify(self.base, pending, replay, impact)

    def test_deleted_changeset_or_edited_delivery_cannot_replace_replay(self):
        for field, change in [
            ("version", self.pending.version), ("log", "假日志"), ("pending", self.pending.pending),
            ("files", {**self.replayed.files, "pnpm-lock.yaml": "0" * 64}),
            ("files", {**self.replayed.files, "packages/ui/package.json": "0" * 64}),
            ("delivery", {**self.replayed.delivery, "dist/index.js": "0" * 64}),
            ("delivery", {**self.replayed.delivery, "dist/index.d.ts": "0" * 64}),
        ]:
            with self.subTest(field=field), self.assertRaises(ValueError):
                verify(self.base, self.pending, self.replayed, "patch", replace(self.replayed, **{field: change}))
        with self.assertRaises(ValueError):
            verify(self.base, self.replayed, None, "patch")

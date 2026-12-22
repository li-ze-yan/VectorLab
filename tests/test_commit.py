from contextlib import redirect_stderr
import io
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from ops.check_commit import LEGACY_TITLES, main


class CommitTests(unittest.TestCase):
    def check_file(self, text):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "提交说明"
            path.write_text(text, encoding="utf-8")
            return subprocess.run(
                ["sh", ".husky/commit-msg", path], text=True, capture_output=True
            )

    def test_chinese_and_technical_names(self):
        for message in ("合并：将 dev 合入 main\n\n修复 GitHub Actions 发布错误\n# On branch main\n",
                        "修复(画布)：恢复缩放位置", "文档：更新规范"):
            self.assertEqual(self.check_file(message).returncode, 0)

    def test_reject_english_and_empty_messages_without_echo(self):
        for message in (
            "fix: 修复部署", "feat(api)!: 修改接口", "Merge branch 'dev' into 主分支",
            "Update workflow", "修复：调整构建\n\nprivate-value", "\n# 中文注释\n",
            "修复构建", "回退：revert changes", "文档(abc)：更新", "新增: 调整",
        ):
            with self.subTest(message=message):
                result = self.check_file(message)
                self.assertEqual(result.returncode, 1)
                self.assertNotIn("private-value", result.stderr + result.stdout)

    @patch("ops.check_commit.git")
    def test_history_includes_merges_and_hides_message(self, git):
        history = "a" * 40 + "\0中文提交\n\0\n" + "b" * 40 + "\0Merge private-value\n\0\n"
        git.side_effect = ["false\n", f"{LEGACY_TITLES}\n{'a' * 40}\n", history]
        with redirect_stderr(io.StringIO()) as errors:
            self.assertEqual(main(["--all"]), 1)
        self.assertIn("b" * 12, errors.getvalue())
        self.assertNotIn("private-value", errors.getvalue())

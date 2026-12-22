"""在隔离索引内增量修复，只将复核通过的暂存文件差异交回原索引。"""

import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

from . import check_privacy
from .check_integration import IsolatedWorkspace
from .check_privacy import git


def names(data):
    return set(data.removesuffix(b"\0").split(b"\0")) if data else set()


class Index(IsolatedWorkspace):
    """只在准备期间借用 Git 对象。格式化与最终检查各有全新的工作目录和索引。"""

    def __init__(self, directory, tree, objects, head):
        directory.mkdir()
        super().__init__(directory, tree)
        self.git("init", "--quiet", "--template=", "--object-format=" + ("sha1" if len(tree) == 40 else "sha256"))
        borrowed = {"GIT_ALTERNATE_OBJECT_DIRECTORIES": json.dumps(objects, ensure_ascii=False)}
        if head:
            self.git("update-ref", "--no-deref", "HEAD", head, **borrowed)
        self.git("read-tree", tree, **borrowed)
        self.git("checkout-index", "--all", **borrowed)
        self.git("repack", "-a", **borrowed)
        self.verify(tree)

    def raw_git(self, *args):
        return self.output("git", *args)

    def verify(self, tree):
        if self.git("write-tree") != tree:
            raise ValueError
        self.git("diff", "--quiet", "--exit-code", "--")

    def tools(self):
        # 复用本机内容寻址缓存，两个快照仍各自按冻结锁文件安装，禁止借用工作区依赖。
        if os.environ.get("PNPM_HOME"):
            self.env["PNPM_HOME"] = os.environ["PNPM_HOME"]
        scripts = self.install()
        self.verify(self.sha)
        if not scripts.get("check:boundaries") or not scripts.get("generate"):
            raise ValueError

    def format(self):
        self.require_files(self.sha, ("lint-staged.config.mjs",))
        self.run("pnpm", "exec", "lint-staged", "--config", "lint-staged.config.mjs",
                 "--concurrent", "false", "--no-stash")
        return self.git("write-tree")

    def changes(self, allowed):
        diff = ("diff", "--cached", "--no-renames", "--no-ext-diff", "--no-textconv", self.sha)
        changed = names(self.raw_git(*diff, "--name-only", "-z"))
        modified = names(self.raw_git(*diff, "--name-only", "-z", "--diff-filter=M"))
        if changed != modified or not changed <= allowed or self.raw_git(*diff, "--summary"):
            raise ValueError
        return changed

    def patch(self, paths):
        return self.raw_git("--literal-pathspecs", "diff", "--cached", "--binary", "--no-renames",
                            "--no-ext-diff", "--no-textconv", "--no-color", self.sha, "--", *paths)


def apply_patch(data, *args):
    subprocess.run(["git", "apply", "--whitespace=nowarn", *args, "-"], input=data,
                   check=True, capture_output=True)


def source_tree():
    return git("write-tree").decode().strip()


def check():
    if check_privacy.check(["--staged"]):
        raise ValueError
    initial = source_tree()
    objects = git("rev-parse", "--path-format=absolute", "--git-path", "objects").decode().rstrip("\n")
    head = git("rev-parse", "--revs-only", "HEAD").decode().strip()
    allowed = names(git("diff", "--cached", "--name-only", "--no-renames", "--diff-filter=AM", "-z"))
    with tempfile.TemporaryDirectory() as scratch:
        root = Path(scratch)
        staged = Index(root / "staged", initial, objects, head)
        staged.tools()
        staged.run("pnpm", "generate")
        staged.verify(initial)
        final = staged.format()
        if check_privacy.check(["--staged"], staged.raw_git):
            raise ValueError
        staged.verify(final)
        changed = staged.changes(allowed)
        result = Index(root / "final", final, str(staged.work / ".git/objects"), head)
        result.tools()
        result.run("pnpm", "check:boundaries")
        result.verify(final)
        if source_tree() != initial:
            raise ValueError
        if changed:
            # 部分暂存的工作文件原样保留。无未暂存改动的文件才同步格式化结果。
            clean = changed - names(git("diff", "--name-only", "--no-renames", "-z"))
            patch = staged.patch(changed)
            working = staged.patch(clean) if clean else None
            if working:
                apply_patch(working, "--check")
            apply_patch(patch, "--cached")
            if working:
                apply_patch(working)
        if source_tree() != final or check_privacy.check(["--staged"]):
            raise ValueError


if __name__ == "__main__":
    try:
        check()
    except (OSError, ValueError, KeyError, TypeError, AttributeError, subprocess.SubprocessError) as error:
        if isinstance(error, subprocess.CalledProcessError):
            # 命令可能回显文件内容。只保留 ESLint 的规则标识，不公开原始诊断。
            raw = re.sub(rb"\x1b\[[;0-9]+m", b"", (error.stdout or b"") + (error.stderr or b""))
            for rule in sorted(set(re.findall(rb"(?m)\b(?:error|warning)\b.*?\s{2,}([@a-z0-9_/-]+)\s*$", raw))):
                if not check_privacy.risk(rule):
                    print("检查规则", rule.decode(), file=sys.stderr)
        sys.exit("提交检查失败。请核对暂存内容、冻结依赖、增量格式化和分层检查。")

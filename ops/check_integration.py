"""在拟集成结果的独立检出内验证契约、真实响应与数据库升级。"""

import argparse
from contextlib import contextmanager
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile


CONTRACT = "apps/api/openapi.json"
MIGRATIONS = "apps/api/prisma/migrations"
BASE_FILES = (CONTRACT, "apps/api/prisma/schema.prisma", MIGRATIONS + "/migration_lock.toml")
API = "@vector-lab/api"
API_COMMAND = ("pnpm", "--filter", API, "--fail-if-no-match")
SHA = re.compile(r"[a-f0-9]{40}|[a-f0-9]{64}")


class IsolatedWorkspace:
    def __init__(self, root, sha):
        self.sha = sha
        self.work = root / "work"
        home = root / "home"
        self.work.mkdir()
        home.mkdir()
        paths = (p for p in os.environ["PATH"].split(os.pathsep)
                 if Path(p).is_absolute() and "node_modules" not in Path(p).parts)
        self.env = {
            "PATH": os.pathsep.join(paths), "HOME": str(home), "CI": "true", "HUSKY": "0",
            "LANG": "en_US.UTF-8", "GIT_CONFIG_NOSYSTEM": "1",
            "GIT_ATTR_NOSYSTEM": "1", "GIT_NO_REPLACE_OBJECTS": "1", "GIT_NO_LAZY_FETCH": "1",
        }

    def output(self, *args, source=False, **extra):
        result = subprocess.run(args, cwd=None if source else self.work, env=dict(self.env, **extra),
                                check=True, stdin=subprocess.DEVNULL, capture_output=True, timeout=600)
        return result.stdout

    def run(self, *args, **options):
        return self.output(*args, **options).decode().strip()

    def git(self, *args, **options):
        return self.run("git", *args, **options)

    def require_files(self, sha, files):
        records = self.git("ls-tree", "-r", sha, "--", *files).splitlines()
        paths = {line.split("\t", 1)[1] for line in records if line.startswith(("100644 blob ", "100755 blob "))}
        if paths != set(files):
            raise ValueError

    def install(self):
        self.require_files(self.sha, ("pnpm-workspace.yaml", "pnpm-lock.yaml", "package.json",
                                      ".node-version", ".nvmrc"))
        manifest = json.loads((self.work / "package.json").read_text())
        node = (self.work / ".node-version").read_text().strip()
        if (self.run("node", "--version") != "v" + node
                or (self.work / ".nvmrc").read_text().strip() != node
                or "pnpm@" + self.run("pnpm", "--version") != manifest["packageManager"]):
            raise ValueError
        self.run("pnpm", "install", "--frozen-lockfile", "--ignore-scripts")
        return manifest["scripts"]


class Candidate(IsolatedWorkspace):
    def checkout(self):
        self.env["GITHUB_SHA"] = self.sha
        if os.environ.get("PG_BIN"):
            self.env["PG_BIN"] = os.environ["PG_BIN"]
        # 源仓库只提供对象位置和格式。隔离索引、替换、嫁接、属性和本机钩子。
        if not SHA.fullmatch(self.sha) or self.git("rev-parse", "--is-shallow-repository", source=True) != "false":
            raise ValueError
        objects = self.git("rev-parse", "--path-format=absolute", "--git-path", "objects", source=True)
        fmt = self.git("rev-parse", "--show-object-format", source=True)
        self.git("init", "--quiet", "--template=", f"--object-format={fmt}")
        borrowed = {"GIT_ALTERNATE_OBJECT_DIRECTORIES": json.dumps(objects, ensure_ascii=False)}
        if self.git("cat-file", "-t", self.sha, **borrowed) != "commit":
            raise ValueError
        self.git("checkout", "--quiet", "--detach", self.sha, **borrowed)
        # 只复制本候选可达对象。应用脚本需要真实 HEAD 和完整历史，不能取得源仓库引用。
        self.git("repack", "-a", **borrowed)
        self.git("fsck", "--no-reflogs", "--no-dangling", "HEAD")
        self.unchanged()

    def unchanged(self):
        if self.git("rev-parse", "HEAD") != self.sha:
            raise ValueError
        self.git("diff", "--cached", "--quiet", "--exit-code", self.sha, "--")
        self.git("diff", "--quiet", "--exit-code", "--")

    def history(self, branches, reviewed):
        if not branches or not set(branches) <= {"dev", "main"}:
            raise ValueError
        self.require_files(self.sha, BASE_FILES)
        if reviewed:
            if (not SHA.fullmatch(reviewed) or len(reviewed) != len(self.sha) or reviewed == self.sha
                    or self.git("cat-file", "-t", reviewed) != "commit"):
                raise ValueError
            self.git("merge-base", "--is-ancestor", reviewed, self.sha)
            self.require_files(reviewed, BASE_FILES)
            return
        parents = self.git("rev-list", "--parents", "-1", self.sha).split()[1:]
        if ("main" in branches or (parents and self.git("rev-list", "--full-history", "-1", *parents,
                                                      "--", CONTRACT, MIGRATIONS))):
            raise ValueError

    def prepare(self):
        scripts = self.install()
        if not scripts.get("generate"):
            raise ValueError
        self.run("pnpm", "generate")
        self.unchanged()
        return scripts

    def test(self, command, *suites, **env):
        # 逐项核对本次新生成的 Vitest 结果，避免脚本空跑或全部跳过仍返回零。
        with tempfile.TemporaryDirectory(dir=self.work.parent) as reports:
            report = Path(reports) / "vitest.json"
            self.run(*API_COMMAND, command, "--reporter=json", f"--outputFile={report}", **env)
            if not report.is_file() or report.is_symlink():
                raise ValueError
            result = json.loads(report.read_text())
            if result["success"] is not True:
                raise ValueError
            for suite in suites:
                expected = self.work / "apps/api/test" / suite
                matches = [test for test in result["testResults"]
                           if Path(test["name"]).resolve() == expected.resolve()]
                if (len(matches) != 1 or not matches[0]["assertionResults"]
                        or any(item["status"] != "passed" for item in matches[0]["assertionResults"])):
                    raise ValueError
        self.unchanged()

    def integration(self, branches, reviewed):
        self.history(branches, reviewed)
        print(f"集成前验证目标 {','.join(sorted(branches))}，候选 {self.sha}，"
              f"受审基准 {reviewed or '尚无，仅验证首次引入的候选'}。", flush=True)
        scripts = self.prepare()
        self.run(*API_COMMAND, "contract:check")
        if reviewed:
            self.run(*API_COMMAND, "contract:compat", reviewed, REVIEWED_CONTRACT_SHA=reviewed)
        self.test("test", "api.test.ts")
        print("契约及真实响应验证通过。", flush=True)
        # 带数据的独立夹具不能替代应用实际升级，后者只在有同源基准时执行。
        self.test("test:integration", "postgres.integration.test.ts", "probes.integration.test.ts")
        print("候选实际迁移重放、隔离夹具带数据升级、漂移与探测容量验证通过。", flush=True)
        if reviewed:
            self.test("test:upgrade", "upgrade.integration.test.ts", REVIEWED_CONTRACT_SHA=reviewed)
            print(f"受审提交 {reviewed} 到 {self.sha} 的实际迁移升级验证通过。", flush=True)
        return scripts


@contextmanager
def isolated(sha):
    with tempfile.TemporaryDirectory() as scratch:
        target = Candidate(Path(scratch), sha)
        target.checkout()
        yield target


def check(branch, candidate, reviewed):
    with isolated(candidate) as target:
        target.integration({branch}, reviewed)


class Arguments(argparse.ArgumentParser):
    def error(self, message):
        self.exit(2, "参数无效。仅接受 --branch dev 或 main 及 --candidate 完整提交 SHA。\n")


if __name__ == "__main__":
    parser = Arguments(description=__doc__, allow_abbrev=False)
    parser.add_argument("--branch", required=True, choices=("dev", "main"))
    parser.add_argument("--candidate", required=True, help="拟集成结果的完整提交 SHA")
    options = parser.parse_args()
    try:
        check(options.branch, options.candidate, os.environ.get("REVIEWED_CONTRACT_SHA", ""))
    except (OSError, ValueError, KeyError, TypeError, AttributeError, subprocess.SubprocessError):
        sys.exit("集成前检查失败。请核对分支与候选、完整历史、受审基准、工具链、契约和迁移。")

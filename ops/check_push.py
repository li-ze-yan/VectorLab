"""按 pre-push 输入检查每个引用，按实际目标提交隔离检查类型。"""

import os
import re
import subprocess
import sys

from . import check_commit, check_integration, check_privacy
from .check_privacy import git, risk


STATIC_BASE = "f44aba5a726bb8277002524019894b154de92c91"
# 封装检查引入前的最后受审版本，独立于纯静态分界及提交标题分界。
LAYERED_BASE = "f44aba5a726bb8277002524019894b154de92c91"
OID = re.compile(rb"(?:[a-f0-9]{40}|[a-f0-9]{64})")


def target(oid, terms):
    """逐层检查标签原始对象，不能只看剥离标签后的提交。"""
    seen = set()
    while OID.fullmatch(oid) and oid not in seen:
        seen.add(oid)
        kind = git("cat-file", "-t", oid).strip()
        if kind == b"commit":
            return oid.decode("ascii")
        if kind != b"tag":
            break
        raw = git("cat-file", "tag", oid)
        if risk(raw, terms):
            raise ValueError
        oid = raw.split(b"\n", 1)[0].removeprefix(b"object ")
    raise ValueError


def targets(lines):
    terms = check_privacy.local_terms()
    commits = {}
    for line in lines:
        source, oid, destination, old = line.rstrip(b"\n").split(b" ")
        if (not source or not destination or risk(source, terms) or risk(destination, terms)
                or not OID.fullmatch(oid) or not OID.fullmatch(old)):
            raise ValueError
        if oid.strip(b"0"):
            branches = commits.setdefault(target(oid, terms), set())
            if destination in (b"refs/heads/dev", b"refs/heads/main"):
                branches.add(destination.decode().split("/")[-1])
    return commits


def verify_types(sha, branches=()):
    """同一实际提交只准备一次。标签或其他分支不产生集成授权。"""
    historical = git("rev-list", LAYERED_BASE).decode().splitlines()
    if LAYERED_BASE not in historical:
        raise ValueError
    with check_integration.isolated(sha) as candidate:
        if branches:
            scripts = candidate.integration(branches, os.environ.get("REVIEWED_CONTRACT_SHA", ""))
        else:
            scripts = candidate.prepare()
        if not scripts.get("typecheck"):
            raise ValueError
        candidate.run("pnpm", "typecheck")
        if sha not in historical:
            if not scripts.get("check:boundaries"):
                raise ValueError
            candidate.run("pnpm", "check:boundaries")
        candidate.unchanged()


def check_history(commits):
    if not commits:
        return []
    for sha in commits:
        if check_privacy.check(["--all", sha]) or check_commit.check_history(sha):
            raise ValueError
    static = git("rev-list", STATIC_BASE).decode().splitlines()
    if STATIC_BASE not in static:
        raise ValueError
    workspace = []
    for sha in commits:
        if sha in static:
            files = git("ls-tree", "-r", "--name-only", sha, "--", "site", "package.json",
                        "pnpm-lock.yaml", "pnpm-workspace.yaml").splitlines()
            page = git("show", f"{sha}:site/index.html")
            if (files != [b"site/index.html"] or b"__COMMIT_SHA__" not in page
                    or b"__SHORT_SHA__" not in page):
                raise ValueError
            print(f"{sha[:12]} 为历史静态版本，工作区类型检查不适用。")
        else:
            workspace.append(sha)
    return workspace


def check(lines):
    commits = targets(lines)
    for sha in check_history(sorted(commits)):
        print(f"隔离验证目标提交 {sha[:12]} 的类型。", flush=True)
        verify_types(sha, commits[sha])


if __name__ == "__main__":
    try:
        if len(sys.argv) == 1:
            check(sys.stdin.buffer)
        elif (len(sys.argv) == 3 and sys.argv[1] == "--ci"
              and git("rev-parse", "HEAD").strip() == sys.argv[2].encode()):
            # CI 继续在该提交的干净检出中运行完整工作区检查。
            check_history([sys.argv[2]])
        else:
            raise ValueError
    except (OSError, ValueError, KeyError, TypeError, AttributeError, subprocess.SubprocessError):
        sys.exit("检查未通过。请核对引用与标签隐私、完整历史、工具链、生成物、类型、分层与集成条件。")

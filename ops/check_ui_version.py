"""从受审工作区执行 UI 升版前演练或已消费记录的独立重放。"""

import argparse
from contextlib import ExitStack
from dataclasses import dataclass
from hashlib import sha256
import json
from pathlib import Path
import re
import subprocess
import sys

from .check_integration import isolated, SHA
from .check_package import FORBIDDEN, PUBLIC_FIELDS, unique, validate_manifest

IMPACTS = ("none", "patch", "minor", "major")
UI = "@vector-lab/ui"


def ensure(ok):
    if not ok:
        raise ValueError("UI 升版输入或结果不匹配")


def read(path):
    ensure(path.is_file() and not path.is_symlink())
    return path.read_bytes()


def records(root):
    """在受信工具所在目录解析 YAML。未执行候选提供的配置或工具。"""
    result = {}
    for path in sorted((root / ".changeset").glob("*.md")):
        if path.name == "README.md":
            continue
        match = re.fullmatch(r"---\n(.*?)\n---\n(.*)", read(path).decode().replace("\r\n", "\n"), re.S)
        ensure(match)
        header, text = match.groups()
        parsed = subprocess.run(
            ["node", "--input-type=module", "-e",
             "import {parse} from 'yaml'; import {readFileSync} from 'node:fs';"
             "console.log(JSON.stringify(parse(readFileSync(0,'utf8'))))"],
            cwd=Path(__file__).resolve().parents[1], input=header, text=True, capture_output=True,
            check=True, timeout=10,
        )
        changes = json.loads(parsed.stdout, object_pairs_hook=unique)
        ensure(isinstance(changes, dict))
        if UI in changes:
            impact = changes[UI]
            summary = text.strip()
            ensure(impact in IMPACTS[1:] and re.search(r"[\u3400-\u9fff]", summary))
            ensure(not FORBIDDEN.search(summary.encode()) and (impact != "major" or "迁移" in summary))
            result[path.name] = (impact, summary)
    return result


@dataclass(frozen=True)
class Snapshot:
    version: str
    delivery: dict
    pending: dict
    log: str
    files: dict


def snapshot(root):
    ui = root / "packages/ui"
    manifest = json.loads(read(ui / "package.json"), object_pairs_hook=unique)
    validate_manifest(manifest)
    delivery = {path: sha256(read(ui / path)).hexdigest()
                for path in ("dist/index.js", "dist/index.d.ts", "README.md")}
    delivery["public"] = {key: manifest[key] for key in PUBLIC_FIELDS if key != "version"}
    log = read(ui / "CHANGELOG.md")
    ensure(not FORBIDDEN.search(log))
    files = {}
    for pattern in ("package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "apps/*/package.json",
                    "packages/*/package.json", "apps/*/CHANGELOG.md", "packages/*/CHANGELOG.md",
                    ".changeset/*.md", ".changeset/config.json", ".changeset/changelog.cjs"):
        for file in root.glob(pattern):
            files[file.relative_to(root).as_posix()] = sha256(read(file)).hexdigest()
    ensure("pnpm-lock.yaml" in files)
    return Snapshot(manifest["version"], delivery, records(root), log.decode(), files)


def increment(version, impact):
    ensure(re.fullmatch(r"(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)", version))
    numbers = list(map(int, version.split(".")))
    index = 3 - IMPACTS.index(impact)
    numbers[index] += 1
    return ".".join(map(str, numbers[:index + 1] + [0] * (2 - index)))


def verify(base, before, replay, impact, after=None):
    ensure(not base.pending and base.version == before.version and base.log == before.log)
    if base.delivery == before.delivery:
        ensure(impact == "none" and not before.pending and replay is None and after is None)
        return "unchanged"
    ensure(impact in IMPACTS[1:] and before.pending and replay and not replay.pending)
    ensure(max((value[0] for value in before.pending.values()), key=IMPACTS.index) == impact)
    expected = increment(base.version, impact)
    ensure(replay.version == expected and replay.delivery == before.delivery)
    ensure(all(".changeset/" + name not in replay.files for name in before.pending))
    sections = re.split(r"^## ", replay.log, flags=re.M)
    ensure(len(sections) > 2 and sections[1].startswith(expected + "\n"))
    ensure(sum(section.startswith(expected + "\n") for section in sections) == 1)
    ensure(sections[2:] == re.split(r"^## ", base.log, flags=re.M)[1:])
    heading = {"patch": "问题修复", "minor": "功能更新", "major": "重大变更"}[impact]
    ensure("### " + heading in sections[1] and not FORBIDDEN.search(replay.log.encode()))
    for _, text in before.pending.values():
        ensure(text.replace("\n", "\n  ") in sections[1])
    if after is not None:
        ensure(after == replay)
        return "consumed"
    return "pending"


def check(candidate, baseline, before, impact):
    chain = [baseline] + ([before] if before else []) + [candidate]
    ensure(len(set(chain)) == len(chain) and all(SHA.fullmatch(value) for value in chain))
    with ExitStack() as stack:
        targets = [stack.enter_context(isolated(sha)) for sha in chain]
        for previous, current in zip(targets, targets[1:]):
            current.git("merge-base", "--is-ancestor", previous.sha, current.sha)
        states = []
        for target in targets:
            target.install()
            target.run("pnpm", "--filter", UI + "...", "--fail-if-no-match", "build")
            target.unchanged()
            states.append(snapshot(target.work))
        base, pending = states[:2]
        replay = None
        if pending.pending:
            # 仅在独立的升版前快照执行版本命令。不会写入用户的工作区。
            target = targets[1]
            target.run("pnpm", "version:apply")
            target.install()
            target.run("pnpm", "--filter", UI + "...", "--fail-if-no-match", "build")
            replay = snapshot(target.work)
        return verify(base, pending, replay, impact, states[2] if before else None)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    cli.add_argument("--candidate", required=True)
    cli.add_argument("--baseline", required=True, help="独立受审的上次 UI 交付提交")
    cli.add_argument("--before", help="已消费时提供受审的升版前提交")
    cli.add_argument("--impact", choices=IMPACTS, required=True, help="独立复核的公开兼容性影响")
    args = cli.parse_args()
    try:
        result = check(args.candidate, args.baseline, args.before, args.impact)
        print("UI 版本复核通过", result, args.candidate)
    except (OSError, ValueError, TypeError, KeyError, subprocess.SubprocessError):
        sys.exit("UI 升版核验失败。请核对独立来源、成品、原始记录及重放结果。")

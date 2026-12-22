"""统一校验新提交与指定推送目标的完整提交历史。"""

import json
from pathlib import Path
import re
import subprocess
import sys


# 仅此提交及其祖先沿用旧标题。与引入工作区的历史节点分开维护。
LEGACY_TITLES = "f44aba5a726bb8277002524019894b154de92c91"
CHOICES = json.loads(Path(__file__).with_name("commit-types.json").read_text(encoding="utf-8"))
TITLE = re.compile(r"([^()：]+)(?:\(([^()：]+)\))?：(\S.*)")
HAN = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff\U00020000-\U0002fa1f]")
ENGLISH_PREFIX = re.compile(
    r"^(?:(?:feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert|hotfix|release)"
    r"(?:\([^)]*\))?!?\s*[:：]|(?:merge|revert)\s|(?:fixup|squash|amend)!)",
    re.IGNORECASE,
)


def valid(message, commit="", *, legacy=False):
    found = False
    for number, line in enumerate(message.splitlines(), 1):
        if not commit and line.startswith("# ------------------------ >8 ------------------------"):
            break
        line = line.strip()
        if not line or (not commit and line.startswith("#")):
            continue
        if not found and not legacy:
            match = TITLE.fullmatch(line)
            if (not match or match[1] not in CHOICES["types"]
                    or (match[2] and match[2] not in CHOICES["scopes"])
                    or not HAN.search(match[3]) or ENGLISH_PREFIX.match(match[3])):
                print(f"提交{commit}标题须为中文类型、可选中文范围、全角冒号和中文摘要。", file=sys.stderr)
                return False
        if not HAN.search(line) or ENGLISH_PREFIX.match(line):
            print(f"提交{commit}第 {number} 行须用中文书写，不能使用英文提交前缀。", file=sys.stderr)
            return False
        found = True
    if not found:
        print(f"提交{commit}缺少中文说明。", file=sys.stderr)
    return found


def git(*args):
    return subprocess.check_output(["git", "--no-replace-objects", *args],
                                   stderr=subprocess.DEVNULL, encoding="utf-8")


def check_history(ref):
    if git("rev-parse", "--is-shallow-repository").strip() != "false":
        print("请获取完整历史后再检查提交说明。", file=sys.stderr)
        return 2
    legacy = set(git("rev-list", LEGACY_TITLES).splitlines())
    if LEGACY_TITLES not in legacy:
        raise ValueError
    history = git("rev-list", "--no-commit-header", "--format=%H%x00%B%x00", ref)
    passed = True
    fields = history.removesuffix("\0\n").split("\0")
    for sha, message in zip(fields[::2], fields[1::2], strict=True):
        sha = sha.strip()
        if not re.fullmatch(r"[0-9a-f]{40}|[0-9a-f]{64}", sha):
            raise ValueError
        if not valid(message, f" {sha[:12]} ", legacy=sha in legacy):
            passed = False
    return 0 if passed else 1


def main(args):
    try:
        if args[:1] == ["--all"]:
            if len(args) == 1:
                return check_history("HEAD")
            if len(args) == 2 and re.fullmatch(r"[a-f0-9]{40}|[a-f0-9]{64}", args[1]):
                return check_history(args[1])
            raise ValueError
        if len(args) == 1:
            message = Path(args[0]).read_text(encoding="utf-8-sig")
            return 0 if valid(message) else 1
        print("请指定提交说明文件或使用 --all 检查完整历史。", file=sys.stderr)
    except (OSError, ValueError, subprocess.CalledProcessError):
        print("无法读取提交说明或提交历史，请检查文件编码和仓库状态。", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

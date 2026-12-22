"""检查索引或完整历史。报告中不包含命中内容。"""

from ipaddress import ip_address
from pathlib import Path
import re
import subprocess
import sys


MAX_FILE_BYTES = 5_000_000
PRIVATE_PATH = re.compile(
    r"(?:^|/)(?:\.local/|\.ssh/|proj-spec/server[^/]*\.md$|ops/install\.sh$|"
    r"(?!\.env\.example$)(?:[^/]*\.)?env(?:\.[^/]*)?$|[^/]+\.local(?:\.[^/]*)?$|"
    r"(?:id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?|authorized_keys|known_hosts|\.netrc|"
    r"credentials\.json|secrets?\.(?:json|ya?ml)|[^/]+\.(?:key|pem|pfx|p12|jks|crt))$)", re.I
)
CREDENTIAL = re.compile(
    rb"-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----|"
    rb"(?:gh[pousr]_|github_pat_|sk-|xox[baprs]-|AKIA|ASIA)[\w-]{16,}|"
    rb"(?:ssh-ed25519|ssh-rsa|ecdsa-sha2-\S+) +[A-Za-z0-9+/]{32,}|"
    rb"SHA256:[A-Za-z0-9+/]{43}|://[^\s/:]+:[^\s/@]+@"
)
ASSIGNMENT = re.compile(
    rb"""(?im)^\s*(?:export\s+)?["']?[\w.-]*(?:password|passwd|api[_-]?key|token|secret|private_key)"""
    rb"""["']?\s*[:=]\s*["']?([\w./+=!@-]{6,})["']?\s*,?\s*(?:#.*)?$"""
)
ADDRESS = re.compile(
    rb"(?<!\w)(?:\d{1,3}\.){3}\d{1,3}(?!\w)|"
    rb"(?i:(?<![\w:])(?=[\da-f]{3,}:|(?:[\da-f]{0,4}:){3})(?:[\da-f]{0,4}:){2,7}[\da-f]{0,4}(?![\w:]))"
)


def risk(data, denied=()):
    if any(value in data for value in denied):
        return "本机敏感信息"
    if CREDENTIAL.search(data):
        return "密钥、令牌或认证信息"
    for value in ASSIGNMENT.findall(data):
        if not value.lower().startswith((b"your_", b"your-", b"example", b"placeholder", b"changeme")):
            return "疑似明文凭据"
    for match in ADDRESS.finditer(data):
        try:
            address = ip_address(match[0].decode("ascii"))
        except ValueError:
            continue
        if not (address.is_loopback or address.is_unspecified):
            return "网络地址"
    return None


def git(*args):
    return subprocess.check_output(["git", "--no-replace-objects", *args], stderr=subprocess.DEVNULL)


def files(history, ref, reader=None):
    read = reader or git
    command = ["log", "--format=", "--root", "-m", ref] if history else ["diff", "--cached"]
    # 关闭重命名检测，使移入敏感路径且内容未变的文件也按新增文件检查。
    records = read(*command, "--raw", "--no-abbrev", "--no-renames", "--diff-filter=ACMT", "-z")
    fields = iter(records.removesuffix(b"\0").split(b"\0") if records else [])
    seen = set()
    for header, name in zip(fields, fields, strict=True):
        _, mode, _, oid, _ = header.split()
        if (name, oid) not in seen:
            seen.add((name, oid))
            yield name, None if mode == b"160000" else oid


def local_terms():
    local = Path(".local/deny.txt")
    values = local.read_bytes().splitlines() if local.is_file() else []
    return [v.strip() for v in values if v.strip() and not v.lstrip().startswith(b"#")]


def check(args, reader=None):
    read = reader or git
    ref = "HEAD"
    if len(args) == 2 and args[0] == "--all":
        if not re.fullmatch(r"[a-f0-9]{40}|[a-f0-9]{64}", args[1]):
            raise ValueError
        ref = args[1]
        args = ["--all"]
    denied = local_terms()
    issues = set()
    if args in (["--all"], ["--staged"]):
        history = args == ["--all"]
        if history and read("rev-parse", "--is-shallow-repository").strip() != b"false":
            raise ValueError
        for name, oid in files(history, ref, read):
            path = name.decode("utf-8", "replace")
            if risk(name, denied):
                issues.add(("已隐藏路径", "路径含敏感信息"))
            elif PRIVATE_PATH.search(path):
                issues.add((path, "本地配置或敏感文件"))
            elif oid:
                size = int(read("cat-file", "-s", oid))
                if size >= MAX_FILE_BYTES:
                    issues.add((path, f"超限文件（{size:,} 字节，须小于 {MAX_FILE_BYTES:,} 字节）"))
                else:
                    kind = risk(read("cat-file", "blob", oid), denied)
                    if kind:
                        issues.add((path, kind))
        messages = read("log", "--format=%B", "-z", ref).split(b"\0") if history else []
    elif len(args) == 2 and args[0] == "--message":
        messages = [Path(args[1]).read_bytes()]
    else:
        raise ValueError
    for message in messages:
        kind = risk(message, denied)
        if kind:
            issues.add(("提交说明", kind))
    for path, kind in sorted(issues):
        print(f"{path!r} 含有{kind}，请移除或缩减后重新暂存。", file=sys.stderr)
    return int(bool(issues))


if __name__ == "__main__":
    try:
        sys.exit(check(sys.argv[1:]))
    except (OSError, ValueError, subprocess.CalledProcessError):
        sys.exit("检查失败，请确认仓库历史完整且待检查文件可读。")

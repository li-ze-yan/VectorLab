"""检查固定环境的截图摘要。只产生候选记录，不写入受审基准。"""
import hashlib
import json
import os
from pathlib import Path
import re
import struct
import subprocess
import sys
import time
import zlib
from .check_privacy import risk, local_terms, git


CORE = dict(zip(("home", "mobile", "404", "500", "503", "loading", "long", "disabled"),
                ("健康页", "移动首屏", "未找到", "页面错误", "服务不可用", "加载中", "长文本", "忙碌按钮")))
READING = {scene + scheme: title + " · " + name
           for scene, title in (("reading", "文档阅读"), ("panel", "文档外观"), ("compact", "窄屏外观"))
           for scheme, name in (("light", "浅色"), ("dark", "深色"))}
SCREENS = tuple(CORE) + tuple(READING)


BROWSERS = ('chromium', 'firefox', 'webkit')
VIEWS = {"desktop": [1280, 800], "mobile": [390, 844], "compact": [320, 480],
         "reading": [1440, 900]}
SHOTS = {f"{browser}-{scene}" for browser in BROWSERS
         for scene in ("home", "mobile", "404", "500", "canvas", "model")}
SHOTS.update("chromium-" + scene for scene in SCREENS)
METRICS = ["chromium-2d.json", "chromium-3d.json", *(name + "-page.json" for name in BROWSERS)]


def unique_object(pairs):
    value = dict(pairs)
    if len(value) != len(pairs):
        raise ValueError("记录中存在重复字段")
    return value


def check_privacy(data, terms):
    if not data.strip() or risk(data, terms):
        raise ValueError("报告隐私检查失败")


def compare(current, baseline, required):
    if set(current["images"]) != set(SCREENS):
        raise ValueError("缺少核心截图")
    if baseline is None:
        if required:
            raise ValueError("未取得受审截图基准")
        return "待人工建立基准"
    if baseline.get("approved") is not True or baseline.get("environment") != current["environment"]:
        raise ValueError("环境不符或基准未经批准")
    if current["images"] != baseline["images"]:
        raise ValueError("截图差异需要人工复核")
    return "匹配受审基准"


def prepare():
    # A filtered or interrupted run must never inherit the previous run's result.
    output = Path("reports")
    if output.is_symlink():
        raise ValueError("报告目录无效")
    output.mkdir(exist_ok=True)
    for name in ["visual-environment.json", "visual-candidate.json", "visual-review.md", "zoom-page.json",
                 *METRICS, *(name + ".png" for name in SHOTS),
                 *(name + ".screen.json" for name in SHOTS if name.startswith("chromium-"))]:
        (output / name).unlink(missing_ok=True)


def trusted_baseline(path, ref, head):
    if path.is_symlink() or any(parent.is_symlink() for parent in path.parents):
        raise ValueError("基准路径不能是符号链接")
    if not ref:
        if path.exists():
            raise ValueError("本地文件不能作为独立批准来源")
        return None
    if (not re.fullmatch(r"[0-9a-f]{40}|[0-9a-f]{64}", ref) or len(ref) != len(head) or ref == head
            or git("cat-file", "-t", ref).strip() != b"commit"):
        raise ValueError("受审策略来源无效")
    target = ref + ":" + path.as_posix()
    if not git("ls-tree", ref, "--", path.as_posix()).startswith(b"100644 blob "):
        raise ValueError("基准必须是普通文件")
    raw = git("cat-file", "blob", target)
    if path.exists() and path.read_bytes() != raw:
        raise ValueError("候选基准与独立批准记录不同")
    return json.loads(raw, object_pairs_hook=unique_object)


def image_digest(data, viewport=None):
    """只接收截图库使用的非隔行 8 位 RGB/RGBA，限制解压尺寸。"""
    if not data.startswith(b"\x89PNG\r\n\x1a\n") or len(data) > 16_000_000:
        raise ValueError("截图无效")
    cursor = 8
    stream = bytearray()
    while cursor + 12 <= len(data):
        length, kind = struct.unpack_from(">I4s", data, cursor)
        end = cursor + 8 + length
        if (end + 4 > len(data) or
                zlib.crc32(data[cursor+4:end]) != int.from_bytes(data[end:end+4], "big")):
            raise ValueError("截图内容损坏")
        body = data[cursor+8:end]
        if cursor == 8:
            if kind != b"IHDR" or length != 13:
                raise ValueError("截图缺少文件头")
            w, h, depth, color, compression, filtering, interlace = struct.unpack(">II5B", body)
            if (not 0 < w <= 4096 or not 0 < h <= 4096 or w * h > 8_388_608 or depth != 8
                    or color not in (2, 6) or compression or filtering or interlace
                    or (viewport and (w != viewport[0] or h < viewport[1]))):
                raise ValueError("截图尺寸或编码不符")
            stride = 1 + w * (3 if color == 2 else 4)
        elif kind == b"IDAT":
            stream.extend(body)
        elif kind == b"IEND":
            if length or end + 4 != len(data) or not stream:
                break
            decoder = zlib.decompressobj()
            try:
                rows = decoder.decompress(stream, stride * h + 1)
            except zlib.error:
                raise ValueError("截图压缩内容无效") from None
            if (not decoder.eof or decoder.unused_data or len(rows) != stride * h
                    or any(mode > 4 for mode in rows[::stride])):
                raise ValueError("截图像素行无效")
            return hashlib.sha256(data).hexdigest()
        elif stream or kind not in {b"sRGB", b"gAMA", b"cHRM", b"pHYs", b"eXIf", b"iCCP"}:
            raise ValueError("截图包含非预期数据")
        cursor = end + 4
    raise ValueError("截图不完整")


def screen_metadata(record, scene, digest):
    viewport = VIEWS["compact" if scene in ("long", "disabled")
                     else "mobile" if scene == "mobile" else "desktop"]
    if scene in READING:
        viewport = VIEWS["mobile" if scene.startswith("compact") else "reading"]
    theme = "dark" if scene in READING and scene.endswith("dark") else "light"
    expected = {"platform": sys.platform, "viewport": viewport, "theme": theme, "locale": "zh-CN",
                "timezone": "UTC", "dpr": 1, "motion": "reduce", "sha256": digest}
    if (any(record.get(k) != v or type(record[k]) is not type(v) for k, v in expected.items())
            or not all(record.get(k) for k in ("release", "browser", "arch", "fonts"))):
        raise ValueError("截图环境或摘要不符")
    return {k: v for k, v in record.items() if k not in ("viewport", "sha256")}


def web_digest():
    # 未提交工作区可能共享同一个 HEAD。另记本轮实际 Web 构建，不用它自动批准。
    digest = hashlib.sha256()
    assets = [Path("apps/web/serve.mjs")]
    for folder in ("apps/web/dist", "apps/web/.tanstack/lab-dist"):
        root = Path(folder)
        if not (root / "server/server.js").is_file():
            raise ValueError("缺少受测构建")
        assets.extend(sorted(p for p in root.rglob("*") if p.suffix in (".js", ".css", ".glb")))
    for asset in assets:
        digest.update(asset.as_posix().encode() + b"\0" + hashlib.sha256(asset.read_bytes()).digest())
    return digest.hexdigest()


def check():
    output = Path("reports")
    if output.is_symlink():
        raise ValueError("报告目录无效")
    terms = local_terms()

    def read(name):
        file = output / name
        if file.is_symlink() or not file.is_file() or file.stat().st_size > 16_000_000:
            raise ValueError("报告缺失或无效")
        data = file.read_bytes()
        check_privacy(data, terms)
        return data

    def metadata(name):
        return json.loads(read(name), object_pairs_hook=unique_object)

    def save(name, data):
        path = output / name
        if path.is_symlink():
            raise ValueError("报告路径无效")
        check_privacy(data, terms)
        path.write_bytes(data)

    current = {"images": {}, "sha": git("rev-parse", "HEAD").decode().strip(),
               "webSha256": web_digest(), "checkedAt": int(time.time())}
    for report in METRICS:
        if not metadata(report):
            raise ValueError("报告为空")
    zoom = output / "zoom-page.json"
    if zoom.exists() or os.environ.get("CI"):
        if not metadata(zoom.name)["samples"]:
            raise ValueError("缺少页面缩放数据")
    else:
        current["zoom"] = "未验证"
    environment = None
    for shot in sorted(SHOTS):
        browser, scene = shot.split("-")
        data = read(shot + ".png")
        if browser == "chromium":
            record = metadata(shot + ".screen.json")
            measured = screen_metadata(record, scene, hashlib.sha256(data).hexdigest())
            # 配色逐场景核验，其他设备、字体与浏览器条件仍须整轮一致。
            measured.pop("theme")
            digest = image_digest(data, record["viewport"])
            if environment is not None and measured != environment:
                raise ValueError("同轮截图环境不同")
            environment = measured
            if scene in SCREENS:
                current["images"][scene] = digest
        else:
            image_digest(data)
    current["environment"] = {**environment, "viewports": VIEWS}
    save("visual-environment.json", json.dumps(current["environment"], indent=2).encode())
    path = Path("e2e/baselines") / (sys.platform + ".json")
    candidate = json.dumps(current, ensure_ascii=False, indent=2).encode()
    save("visual-candidate.json", candidate)
    lines = ["# 界面复核候选", "", "本机验证，不表示批准。亮色遮挡处为动态构建号或请求编号。",
             "环境和逐图摘要见[候选记录](visual-candidate.json)。", ""]
    for scene, title in {**CORE, **READING}.items():
        lines.extend([f"## {title}", "", f"![{title}](chromium-{scene}.png)", ""])
    save("visual-review.md", "\n".join(lines).encode())
    baseline = trusted_baseline(path, os.environ.get("REVIEWED_POLICY_SHA"), current["sha"])
    print(compare(current, baseline, os.environ.get("GITHUB_REF") == "refs/heads/main"))


if __name__ == "__main__":
    try:
        if sys.argv[1:] == ["--prepare"]:
            prepare()
        elif sys.argv[1:] == ["--screen-text"]:
            check_privacy(sys.stdin.buffer.read(), local_terms())
        else:
            check()
    except (OSError, ValueError, KeyError, TypeError, AttributeError, subprocess.CalledProcessError):
        sys.exit("截图缺失、隐私检查或基准核验未通过，请在本机复核。")

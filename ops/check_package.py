"""离线复核唯一公开候选包，不提取到磁盘，不回显命中内容。"""
import gzip
import hashlib
from io import BytesIO
import json
from pathlib import Path
import re
import sys
import tarfile

from ops.check_privacy import local_terms, risk

ALLOWED = {"package/" + name for name in (
    "package.json", "dist/index.js", "dist/index.d.ts", "README.md", "CHANGELOG.md"
)}
FORBIDDEN = re.compile(
    rb"sourceMappingURL|sourceURL|data:[^ ]*;base64,|file://|workspace:|process\.env|"
    rb"@vector-lab/(?!ui\b)|/api/|\.env\b|/Users/|/home/|/private/|(?:http|ftp)s?://|"
    rb"\.\.[/\\]|(?:^|[^\w-])(?:apps|packages|tooling|node_modules|src|proj-spec)[/\\]|"
    rb"(?<![\w-])[a-z]:[/\\]|\b(?:tsconfig|vite\.config)\.", re.I
)


def unique(entries):
    result = dict(entries)
    if len(result) != len(entries):
        raise ValueError
    return result


PUBLIC_FIELDS = (
    "name", "version", "description", "license", "type", "sideEffects", "files", "exports",
    "types", "publishConfig", "dependencies", "peerDependencies",
)
DEVELOPMENT = {
    "@testing-library/dom": "10.4.2", "@testing-library/react": "16.3.3",
    "@types/react": "19.3.4", "@types/react-dom": "19.3.0", "jsdom": "31.3.0",
    "motion": "15.0.3", "react": "19.3.1", "react-dom": "19.3.1", "vite": "8.4.5",
}
CONFIGURED = {**DEVELOPMENT, "@vector-lab/typescript-config": "workspace:*",
              "@types/node": "24.19.5", "vitest": "4.1.12"}


def validate_manifest(expected):
    if (set(expected) != {*PUBLIC_FIELDS, "scripts", "devDependencies"}
            or expected["name"] != "@vector-lab/ui" or expected["type"] != "module"
            or expected["description"] != "Accessible React primitives and Tailwind class utilities"
            or expected["license"] != "UNLICENSED"
            or expected["sideEffects"] is not False
            or expected["files"] != ["dist", "README.md", "CHANGELOG.md"]
            or expected["types"] != "./dist/index.d.ts"
            or expected["exports"] != {".": {"types": expected["types"], "import": "./dist/index.js"}}
            or expected["publishConfig"] != {"access": "public"}
            or expected["scripts"] != {"test": "vitest run", "typecheck": "tsc --noEmit",
                                       "build": "vite build && tsc -p tsconfig.build.json"}
            or expected["dependencies"] != {"clsx": "2.1.1", "tailwind-merge": "3.7.3"}
            or expected["peerDependencies"] != {"react": "^19.0.0", "react-dom": "^19.0.0",
                                                "motion": "^15.0.3"}
            or expected["devDependencies"] not in (DEVELOPMENT, CONFIGURED, {**CONFIGURED, "@vector-lab/motion": "workspace:*"})
            or not re.fullmatch(r"\d+\.\d+\.\d+(?:-[\w.-]+)?", expected["version"])):
        raise ValueError
    return {field: expected[field] for field in PUBLIC_FIELDS}


def public_manifest():
    source = json.loads(Path("packages/ui/package.json").read_bytes(), object_pairs_hook=unique)
    return validate_manifest(source)


def scan(blob, denied=()):
    if not 0 < len(blob) < 5_000_000:
        raise ValueError
    with gzip.GzipFile(fileobj=BytesIO(blob)) as stream:
        raw = stream.read(5_000_000)
    if len(raw) >= 5_000_000 or len(raw) % 512 or risk(raw, denied):
        raise ValueError
    expected = public_manifest()
    files = {}
    with tarfile.open(fileobj=BytesIO(raw), mode="r:") as archive:
        end = 0
        for item in archive:
            if (item.name not in ALLOWED or item.name in files or not item.isfile()
                    or item.pax_headers or item.offset != end or item.offset_data != end + 512
                    or item.linkname or item.mode & 0o7111 or item.size <= 0):
                raise ValueError
            data = archive.extractfile(item).read()
            end = item.offset_data + (item.size + 511) // 512 * 512
            if (len(data) != item.size or risk(data, denied) or FORBIDDEN.search(data)
                    or not data.decode("utf-8").strip()):
                raise ValueError
            if item.name == "package/package.json":
                actual = json.loads(data, object_pairs_hook=unique)
                if (actual != expected or actual["sideEffects"] is not False
                        or list(actual["exports"]["."]) != ["types", "import"]):
                    raise ValueError
            files[item.name] = hashlib.sha256(data).hexdigest()
        if set(files) != ALLOWED or len(raw) - end < 1024 or any(raw[end:]):
            raise ValueError
    return {"name": expected["name"], "version": expected["version"], "access": "public",
            "metadata": expected, "sha512": hashlib.sha512(blob).hexdigest(),
            "files": [{"path": f, "sha256": files[f]} for f in sorted(files)]}


if __name__ == "__main__":
    try:
        candidate = Path(sys.argv[1])
        if not candidate.is_file() or candidate.is_symlink() or candidate.stat().st_size >= 5_000_000:
            raise ValueError
        print(json.dumps(scan(candidate.read_bytes(), local_terms()), ensure_ascii=False))
    except Exception:
        sys.exit("候选包不可读或未通过内容、隐私及元数据检查。")

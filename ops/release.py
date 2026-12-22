"""静态版本的校验、切换、备份和回滚。"""

import gzip
import hashlib
import http.client
import io
import json
import logging
import os
from pathlib import Path
import re
import shutil
import stat
import tarfile
import tempfile
import uuid


MAX_BYTES = 32 * 1024 * 1024
LOG = logging.getLogger("release")


class ReleaseError(Exception):
    pass


class HTTPProbeError(ReleaseError):
    def __init__(self, status):
        super().__init__(f"unexpected version or HTTP status {int(status)}")


STATIC_FILES = {"index.html", "version.txt"}


def unpack(stream, digest, site, *, static=False):
    data = stream.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES or hashlib.sha256(data).hexdigest() != digest:
        raise ReleaseError("invalid archive size or SHA256")
    with gzip.GzipFile(fileobj=io.BytesIO(data)) as compressed:
        raw = compressed.read(MAX_BYTES + 1)
    if len(raw) > MAX_BYTES:
        raise ReleaseError("expanded archive too large")
    entries = set()
    end = 0
    with tarfile.open(fileobj=io.BytesIO(raw), mode="r:") as archive:
        for count, member in enumerate(archive, 1):
            if static:
                if (member.name not in STATIC_FILES or member.name in entries
                        or member.pax_headers or member.offset != end or member.offset_data != end + 512
                        or member.linkname
                        or member.type not in (tarfile.REGTYPE, tarfile.AREGTYPE)):
                    raise ReleaseError("unexpected static member")
                entries.add(member.name)
                end = member.offset_data + (member.size + 511) // 512 * 512
            name = Path(member.name)
            if count > 4096 or name.is_absolute() or any(s.startswith(".") for s in name.parts):
                raise ReleaseError("invalid path or too many archive members")
            if member.isdir():
                continue
            if not member.isreg() or member.sparse is not None or not 0 <= member.size <= MAX_BYTES:
                raise ReleaseError("only regular static files are allowed")
            path = site / name
            path.parent.mkdir(parents=True, exist_ok=True)
            with path.open("xb") as dst, archive.extractfile(member) as src:
                shutil.copyfileobj(src, dst)
        if static and (entries != STATIC_FILES or len(raw) % 512 or len(raw) - end < 1024
                       or raw[end:].strip(b"\0")):
            raise ReleaseError("invalid static package")


def verify_static(data, digest, sha):
    """用于构建、交接和激活的固定清单，不从上传内容推导。"""
    if not re.fullmatch("[0-9a-f]{40}", sha):
        raise ReleaseError("invalid commit")
    with tempfile.TemporaryDirectory() as folder:
        site = Path(folder)
        unpack(io.BytesIO(data), digest, site, static=True)
        page = (site / "index.html").read_text(encoding="utf-8")
        if ((site / "version.txt").read_bytes() != (sha + "\n").encode("ascii")
                or re.findall(r'<meta name="revision" content="([^"]*)">', page) != [sha]
                or re.findall(r'<a href="version.txt"><code>([^<]*)</code></a>', page) != [sha[:12]]):
            raise ReleaseError("static files do not match target")


def package_static(site, sha):
    members = list(site.iterdir())
    if ({file.name for file in members} != STATIC_FILES
            or any(file.is_symlink() or not file.is_file() for file in members)):
        raise ReleaseError("invalid static build")
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w:gz", format=tarfile.USTAR_FORMAT) as archive:
        for file in sorted(members):
            entry = tarfile.TarInfo(file.name)
            entry.size = file.stat().st_size
            with file.open("rb") as source:
                archive.addfile(entry, source)
    data = buffer.getvalue()
    digest = hashlib.sha256(data).hexdigest()
    verify_static(data, digest, sha)
    return data, digest


def manifest(site):
    """逐级核对目录，拒绝链接、特殊文件和无法读取的子树。"""
    if site.is_symlink() or not site.is_dir():
        raise ReleaseError("invalid site directory")
    pending = [site]
    files = {}
    while pending:
        for path in pending.pop().iterdir():
            info = path.lstat()
            if stat.S_ISDIR(info.st_mode):
                pending.append(path)
            elif stat.S_ISREG(info.st_mode) and info.st_nlink == 1:
                files[str(path.relative_to(site))] = hashlib.sha256(path.read_bytes()).hexdigest()
            else:
                raise ReleaseError("invalid release file")
    return files


def verify(site):
    index = site.parent / "manifest.json"
    if (index.is_symlink() or not index.is_file() or index.stat().st_nlink != 1
            or manifest(site) != json.loads(index.read_text())):
        raise ReleaseError("release or backup integrity check failed")
    sha = (site / "version.txt").read_text().strip()
    if not re.fullmatch("[0-9a-f]{40}", sha) or sha.encode() not in (site / "index.html").read_bytes():
        raise ReleaseError("site and version do not match")
    return sha


class ReleaseStore:
    """调用方必须串行执行版本切换。"""

    def __init__(self, root, check, is_latest=None):
        root = root.resolve()
        self.releases = root / "releases"
        self.releases.mkdir(exist_ok=True)
        self.current = root / "current"
        self.previous = root / "previous"
        self.operations = root / "operations"
        self.operations.mkdir(mode=0o700, exist_ok=True)
        self.check = check
        self.is_latest = is_latest

    def _identity(self, site):
        match = re.fullmatch(r"([a-f0-9]{40})-[a-z0-9_]+", site.parent.name)
        if (not match or site.name != "site" or site.parent.parent != self.releases
                or not site.is_dir() or site.resolve() != site):
            raise ReleaseError("unknown release directory")
        return match[1]

    def _verified(self, site):
        sha = self._identity(site)
        if verify(site) != sha:
            raise ReleaseError("release identity mismatch")
        return sha

    def resume_recovery(self, operation_id, sha, allowed):
        recovery_id = "automatic:" + operation_id
        record = self._record(recovery_id)
        if record.exists():
            prior = json.loads(record.read_text())
            if prior["id"] != recovery_id or prior["expected"] != sha:
                raise ReleaseError("conflicting recovery request")
            if prior["target"] is None:
                self._withdraw(record, prior, allowed)
            else:
                self.restore(recovery_id, sha, prior["target"], allowed)
            raise ReleaseError("deployment already rolled back")

    def _withdraw(self, path, record, allowed):
        """首次部署没有旧版，只能撤下该次失败的目录。"""
        if record["state"] == "done":
            return
        if record["state"] != "pending" or not callable(allowed) or not allowed():
            raise ReleaseError("superseded withdrawal")
        if self.current.is_symlink():
            live = self.current.resolve()
            if self._identity(live) != record["expected"] or live.parent.name != record["failed"]:
                raise ReleaseError("unexpected live release")
            self.current.unlink()
        elif self.current.exists():
            raise ReleaseError("unknown live entry")
        self._persist(path, {**record, "state": "done"})

    def deploy(self, sha, digest, stream, *, operation_id=None, authorize=None, recovery_allowed=None):
        if not re.fullmatch("[0-9a-f]{40}", sha):
            raise ReleaseError("invalid commit")
        if operation_id is not None:
            self.resume_recovery(operation_id, sha, recovery_allowed)
        with tempfile.TemporaryDirectory(dir=self.releases) as staging:
            folder = Path(staging)
            site = folder / "site"
            unpack(stream, digest, site)
            (folder / "manifest.json").write_text(json.dumps(manifest(site)))
            if verify(site) != sha:
                raise ReleaseError("unexpected commit in package")
            if self.is_latest and not self.is_latest(sha):
                LOG.info("Skipping superseded commit %s", sha)
                return
            if self.current.is_symlink() and self._verified(self.current.resolve()) == sha:
                self.check(sha)
                LOG.info("Already healthy at %s", sha)
                return
            self._activate(self._copy(site, sha), operation_id=operation_id,
                           authorize=authorize, recovery_allowed=recovery_allowed)

    def rollback(self, *, operation_id=None, expected=None, target=None, allowed=None):
        if operation_id is not None:
            return self.restore("manual:" + operation_id, expected, target, allowed)
        # Backwards-compatible, process-local call for the generic backup tool.
        if not self.previous.is_symlink():
            raise ReleaseError("no previous version available")
        self._activate(self.previous.resolve(), manual=True)

    def _record(self, operation_id):
        return self.operations / (hashlib.sha256(operation_id.encode()).hexdigest() + ".json")

    @staticmethod
    def _persist(path, value):
        temp = path.with_suffix(".new")
        with temp.open("w") as out:
            json.dump(value, out)
            out.flush()
            os.fsync(out.fileno())
        os.replace(temp, path)
        folder = os.open(path.parent, os.O_RDONLY)
        try:
            os.fsync(folder)
        finally:
            os.close(folder)

    def restore(self, operation_id, expected, target, allowed, *, backup=None):
        """A retry must resolve the original backup, even after the previous link changes."""
        if (not operation_id.partition(":")[2] or not callable(allowed)
                or not all(isinstance(v, str) and re.fullmatch("[a-f0-9]{40}", v)
                           for v in (expected, target)) or target == expected):
            raise ReleaseError("incomplete rollback authorization")
        key = {"id": operation_id, "expected": expected, "target": target}
        path = self._record(operation_id)
        if path.exists():
            record = json.loads(path.read_text())
            if any(record[k] != v for k, v in key.items()):
                raise ReleaseError("conflicting rollback request")
            if record["state"] == "done":
                return target
            if record["state"] != "pending":
                raise ReleaseError("manual review required after failed recovery")
            backup = self.releases / record["backup"] / "site"
        else:
            if not allowed() or not self.current.is_symlink():
                raise ReleaseError("stale or unauthorized recovery")
            if backup is None:
                if not self.previous.is_symlink():
                    raise ReleaseError("no previous version available")
                backup = self.previous.resolve()
            if self._verified(backup) != target:
                raise ReleaseError("unexpected backup version")
            record = {**key, "state": "pending", "backup": backup.parent.name,
                      "files": manifest(backup)}
            self._persist(path, record)
        if (self._verified(backup) != target
                or manifest(backup) != record["files"] or not self.current.is_symlink()):
            raise ReleaseError("invalid recovery state")
        live = self.current.resolve()
        active = self._identity(live)
        try:
            version = verify(live)
        except (OSError, ValueError, ReleaseError):
            # A damaged live tree can still be identified by its managed release directory.
            if active != expected:
                raise ReleaseError("unknown live release") from None
        else:
            if version != active:
                raise ReleaseError("live version conflicts with directory identity")
        if active not in (expected, target) or not allowed():
            raise ReleaseError("superseded recovery")
        try:
            if active != target:
                self._point(self.current, backup)
            self.check(target)
        except Exception:
            self._persist(path, {**record, "state": "failed"})
            raise ReleaseError("backup activation failed") from None
        self._persist(path, {**record, "state": "done"})
        return target

    def _copy(self, source, sha):
        folder = Path(tempfile.mkdtemp(prefix=sha + "-", dir=self.releases))
        shutil.copytree(source.parent, folder, dirs_exist_ok=True)
        if verify(folder / "site") != sha:
            raise ReleaseError("copy verification failed")
        folder.chmod(0o755)
        return folder / "site"

    @staticmethod
    def _point(link, target):
        temp = link.with_suffix(".new")
        temp.unlink(missing_ok=True)
        temp.symlink_to(target)
        os.replace(temp, link)

    def _activate(self, target, manual=False, operation_id=None, authorize=None, recovery_allowed=None):
        sha = self._verified(target)
        backup = None
        damaged = None
        if self.current.is_symlink():
            live = self.current.resolve()
            old = self._identity(live)
            try:
                version = verify(live)
            except (OSError, ValueError, ReleaseError):
                if not manual:
                    raise
                damaged = live
                LOG.warning("Recovering a damaged live site from the verified backup")
            else:
                if version != old:
                    raise ReleaseError("live version conflicts with directory identity")
                backup = self._copy(live, old)
                LOG.info("已验证备份 %s", old)
        elif self.current.exists():
            raise ReleaseError("unknown live entry")
        else:
            LOG.info("First deployment, no previous version")
        if operation_id is not None and not callable(recovery_allowed):
            raise ReleaseError("recovery ordering check required")
        if authorize:
            authorize()
        try:
            self._point(self.current, target)
            self.check(sha)
            if backup:
                self._point(self.previous, backup)
            elif damaged:
                self.previous.unlink()
        except Exception as exc:
            reason = str(exc) if isinstance(exc, HTTPProbeError) else "switch or verification error"
            LOG.error("Activation of %s failed: %s", sha, reason)
            recovery_id = "automatic:" + (operation_id or uuid.uuid4().hex)
            allowed = recovery_allowed or (lambda: True)
            try:
                if backup:
                    self.restore(recovery_id, sha, old, allowed, backup=backup)
                    LOG.info("Restored and verified %s", old)
                elif damaged:
                    self._point(self.current, damaged)
                    raise ReleaseError("cannot recover damaged live site")
                else:
                    path = self._record(recovery_id)
                    record = {"id": recovery_id, "expected": sha, "target": None,
                              "failed": target.parent.name, "state": "pending"}
                    self._persist(path, record)
                    self._withdraw(path, record, allowed)
                    LOG.info("Withdrew failed first release")
            except Exception:
                raise ReleaseError("ROLLBACK FAILED: manual review required") from None
            raise ReleaseError(f"deployment failed: {reason}") from None
        LOG.info("Active and verified: %s", sha)
        if not damaged:
            self._prune()

    def _prune(self):
        keep = {link.resolve().parent for link in (self.current, self.previous) if link.is_symlink()}
        for record in self.operations.glob("*.json"):
            recovery = json.loads(record.read_text())
            if recovery["state"] != "done" and recovery.get("backup"):
                keep.add(self.releases / recovery["backup"])
        for folder in self.releases.iterdir():
            if folder not in keep and re.fullmatch(r"[a-f0-9]{40}-[a-z0-9_]+", folder.name):
                try:
                    shutil.rmtree(folder)
                except OSError:
                    LOG.warning("Cannot clean unused release")


def check_http(host, sha):
    for path in ("/version.txt", "/"):
        conn = http.client.HTTPConnection("127.0.0.1", timeout=5)
        try:
            conn.request("GET", path, headers={"Host": host, "Cache-Control": "no-cache"})
            res = conn.getresponse()
            body = res.read()
            matches = body.strip() == sha.encode() if path == "/version.txt" else sha.encode() in body
            if res.status != 200 or not matches:
                raise HTTPProbeError(res.status)
        finally:
            conn.close()

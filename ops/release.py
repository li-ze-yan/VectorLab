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
import tarfile
import tempfile


MAX_BYTES = 32 * 1024 * 1024
LOG = logging.getLogger("release")


class ReleaseError(Exception):
    pass


def unpack(stream, digest, site):
    data = stream.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES or hashlib.sha256(data).hexdigest() != digest:
        raise ReleaseError("invalid archive size or SHA256")
    with gzip.GzipFile(fileobj=io.BytesIO(data)) as compressed:
        raw = compressed.read(MAX_BYTES + 1)
    if len(raw) > MAX_BYTES:
        raise ReleaseError("expanded archive too large")
    with tarfile.open(fileobj=io.BytesIO(raw), mode="r:") as archive:
        for count, member in enumerate(archive, 1):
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


def manifest(site):
    return {str(p.relative_to(site)): hashlib.sha256(p.read_bytes()).hexdigest()
            for p in site.rglob("*") if p.is_file()}


def verify(site):
    sha = (site / "version.txt").read_text().strip()
    if not re.fullmatch("[0-9a-f]{40}", sha) or sha.encode() not in (site / "index.html").read_bytes():
        raise ReleaseError("site and version do not match")
    if manifest(site) != json.loads((site.parent / "manifest.json").read_text()):
        raise ReleaseError("release or backup integrity check failed")
    return sha


class ReleaseStore:
    """调用方必须串行执行版本切换。"""

    def __init__(self, root, check, is_latest=None):
        root = root.resolve()
        self.releases = root / "releases"
        self.releases.mkdir(exist_ok=True)
        self.current = root / "current"
        self.previous = root / "previous"
        self.check = check
        self.is_latest = is_latest

    def deploy(self, sha, digest, stream):
        if not re.fullmatch("[0-9a-f]{40}", sha):
            raise ReleaseError("invalid commit")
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
            if self.current.is_symlink() and verify(self.current.resolve()) == sha:
                self.check(sha)
                LOG.info("Already healthy at %s", sha)
                return
            self._activate(self._copy(site, sha))

    def rollback(self):
        if not self.previous.is_symlink():
            raise ReleaseError("no previous version available")
        self._activate(self.previous.resolve(), manual=True)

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

    def _activate(self, target, manual=False):
        sha = verify(target)
        backup = None
        damaged = None
        if self.current.is_symlink():
            live = self.current.resolve()
            try:
                old = verify(live)
            except (OSError, ValueError, ReleaseError):
                if not manual:
                    raise
                damaged = live
                LOG.warning("Recovering a damaged live site from the verified backup")
            else:
                backup = self._copy(live, old)
                LOG.info("已验证备份 %s", old)
        else:
            LOG.info("First deployment, no previous version")
        try:
            self._point(self.current, target)
            self.check(sha)
            if backup:
                self._point(self.previous, backup)
            elif damaged:
                self.previous.unlink()
        except Exception as exc:
            LOG.error("Activation of %s failed: %s", sha, exc)
            try:
                if backup:
                    self._point(self.current, backup)
                    self.check(old)
                    LOG.info("Restored and verified %s", old)
                elif damaged:
                    self._point(self.current, damaged)
                    raise ReleaseError("cannot recover damaged live site")
                else:
                    self.current.unlink(missing_ok=True)
                    LOG.info("Withdrew failed first release")
            except Exception as recovery:
                raise ReleaseError(f"ROLLBACK FAILED: {recovery}") from exc
            raise ReleaseError(f"deployment failed: {exc}") from exc
        LOG.info("Active and verified: %s", sha)
        if not damaged:
            self._prune()

    def _prune(self):
        keep = {link.resolve().parent for link in (self.current, self.previous) if link.is_symlink()}
        for folder in self.releases.iterdir():
            if folder not in keep and re.fullmatch(r"[a-f0-9]{40}-[a-z0-9_]+", folder.name):
                try:
                    shutil.rmtree(folder)
                except OSError as exc:
                    LOG.warning("Cannot clean unused release: %s", exc)


def check_http(host, sha):
    for path in ("/version.txt", "/"):
        conn = http.client.HTTPConnection("127.0.0.1", timeout=5)
        try:
            conn.request("GET", path, headers={"Host": host, "Cache-Control": "no-cache"})
            res = conn.getresponse()
            body = res.read()
            matches = body.strip() == sha.encode() if path == "/version.txt" else sha.encode() in body
            if res.status != 200 or not matches:
                raise ReleaseError(f"unexpected version or status {res.status} for {path}")
        finally:
            conn.close()

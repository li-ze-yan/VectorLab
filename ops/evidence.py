"""Checks for independent, reviewed release evidence. No upload or approval side effects."""

import base64
import hashlib
import io
import json
import re
import time

from .release import ReleaseError, verify_static
from .check_package import scan
from .check_privacy import local_terms


def require(condition):
    if not condition:
        raise ReleaseError("发布证据不完整、来源不匹配或已失效")


def fingerprint(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def timestamp(value):
    require(type(value) is int and value > 0)
    return value


def verify(policy, run, expected, now):
    """policy and run must come from trusted sources, independently of the archive.

    The selected run/attempt must be the latest authorized attempt. All job results
    are scoped to that attempt. A retry may not import older completed jobs.
    """
    timestamp(now)
    require(policy["kind"] in {"static", "npm"} and policy["kind"] == expected["kind"])
    require(re.fullmatch(r"[0-9a-f]{40}", policy["version"]))
    require(policy["version"] != expected["sha"])
    require(re.fullmatch(r"[0-9a-f]{64}", policy["workflowDigest"]))
    require(run["policy"] == policy["version"] and not policy.get("revoked", False))
    require(isinstance(policy["events"], list) and run["event"] in policy["events"] and run["latest"] is True)
    for key in ("repository", "branch", "workflow", "workflowDigest"):
        require(run[key] and run[key] == policy[key])
    for key in ("repository", "sha", "run", "attempt", "digest"):
        require(run[key] and run[key] == expected[key])
    require(re.fullmatch(r"[0-9a-f]{40}", run["sha"]))
    require(all(re.fullmatch(r"[1-9][0-9]*", run[key]) for key in ("run", "attempt")))
    length = 64 if policy["kind"] == "static" else 128
    require(len(run["digest"]) == length and re.fullmatch("[0-9a-f]+", run["digest"]))
    required = policy["required"]
    require(required and required.keys() == run["jobs"].keys())
    ends = [timestamp(run["artifactExpiresAt"])]
    for name, lifetime in required.items():
        job = run["jobs"][name]
        require(job["conclusion"] == "success")
        require(timestamp(job["completedAt"]) <= now)
        ends.append(job["completedAt"] + timestamp(lifetime))
    # A waiver is valid only for the reviewed scope and until its own deadline.
    require(run["exceptions"].keys() == policy["exceptions"].keys())
    for key, scope in run["exceptions"].items():
        waiver = policy["exceptions"][key]
        require(waiver["scope"] == scope and waiver["revoked"] is False)
        ends.append(timestamp(waiver["expiresAt"]))
    require(now < min(ends))
    return min(ends)


def verify_consumers(report):
    """独立复核两次实际解析、同一压缩包和供应链报告之间的绑定。"""
    package = report["package"]
    supply = report["supply"]
    require(report.get("lockSha256") == supply["lockSha256"])
    require(re.fullmatch(r"[0-9a-f]{64}", report.get("sourceSha256", "")))
    require(sorted(report.get("consumers", [])) == ["npm", "pnpm"])
    resolutions = report.get("resolutions")
    require(isinstance(resolutions, dict) and set(resolutions) == {"npm", "pnpm"})
    ui = package["name"] + "@" + package["version"]
    integrity = "sha512-" + base64.b64encode(bytes.fromhex(package["sha512"])).decode("ascii")
    for tool, result in resolutions.items():
        require(isinstance(result, dict) and result.get("tool") == tool)
        require(set(result) == {"tool", "archiveSha512", "lockSha256", "roots", "components", "sha256"})
        require(result.get("archiveSha512") == package["sha512"])
        require(re.fullmatch(r"[0-9a-f]{64}", result.get("lockSha256", "")))
        expected = fingerprint({k: value for k, value in result.items() if k != "sha256"})
        require(result.get("sha256") == expected == supply.get(tool + "ResolutionSha256"))
        require(isinstance(result.get("components"), list) and isinstance(result.get("roots"), list))
        fields = {"id", "integrity", "source", "role", "dependsOn"}
        require(all(isinstance(item, dict) and set(item) == fields and isinstance(item["id"], str)
                    for item in result["components"]))
        components = {item["id"]: item for item in result["components"]}
        require(len(components) == len(result["components"]) and ui in result["roots"])
        peers = set(package["metadata"].get("peerDependencies", {}))
        direct = peers | set(package["metadata"].get("dependencies", {}))
        require(len(set(result["roots"])) == len(result["roots"]))
        require(peers <= {ref.rsplit("@", 1)[0] for ref in result["roots"]})
        visited = set()
        pending = set(result["roots"])
        while pending:
            ref = pending.pop()
            item = components.get(ref)
            require(item and isinstance(item.get("dependsOn"), list))
            if ref == ui:
                require(item.get("role") == "candidate" and item.get("source") == "archive"
                        and item.get("integrity") == integrity)
                require({dep.rsplit("@", 1)[0] for dep in item["dependsOn"]} == direct)
            else:
                require(item.get("role") in ("host", "external", "verification")
                        and item.get("source") == "npm"
                        and re.fullmatch(r"sha512-[A-Za-z0-9+/]{86}==", item.get("integrity", "")))
                require((item["role"] == "host") == (ref.rsplit("@", 1)[0] in peers))
            visited.add(ref)
            pending.update(set(item["dependsOn"]) - visited)
        require(visited == set(components))
    rebuild = supply.get("rebuild")
    require(isinstance(rebuild, dict) and rebuild.get("entry") == package["name"])
    for field in ("sourceSha256", "buildConfigSha256", "typesConfigSha256", "jsSha256", "typesSha256"):
        require(re.fullmatch(r"[0-9a-f]{64}", rebuild.get(field, "")))
    files = {entry["path"]: entry["sha256"] for entry in package["files"]}
    require(files.get("package/dist/index.js") == rebuild["jsSha256"])
    require(files.get("package/dist/index.d.ts") == rebuild["typesSha256"])
    require(fingerprint(rebuild) == supply.get("uiRebuildSha256"))
    inline = rebuild.get("inline")
    fields = {"sourceSha256", "jsSha256", "typesSha256"}
    require(isinstance(inline, list) and len(inline) == 2)
    for item, name in zip(inline, ("presets", "react")):
        require(isinstance(item, dict) and set(item) == fields | {"entry", "version"})
        require(item["entry"] == "@vector-lab/motion/" + name)
        require(re.fullmatch(r"(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)", item["version"]))
        require(all(re.fullmatch(r"[0-9a-f]{64}", item[key]) for key in fields))
    require(inline[0]["version"] == inline[1]["version"])


def inspect_npm(command, policy, run, archive, report, rescan, now, approval):
    """Validate a manual, local decision against the actual bytes and both reports."""
    expires = verify(policy, run, command, now)
    package = report["package"]
    require(run.get("reportDigest") == fingerprint(report))
    supply = report.get("supply")
    require(isinstance(supply, dict))
    for name in ("lockSha256", "reportSha256", "sbomSha256"):
        require(re.fullmatch(r"[0-9a-f]{64}", supply.get(name, "")))
    require(command["kind"] == "npm" and package["access"] == "public")
    for key in ("repository", "sha", "run", "attempt"):
        require(report[key] == command[key])
    require(package["name"] == command["name"] == policy["package"])
    require(package["version"] == command["version"])
    license_id = package["metadata"].get("license")
    require(license_id and license_id != "UNLICENSED" and license_id == policy.get("license"))
    require(all(package["metadata"][k] == package[k] for k in ("name", "version")))
    require(package["files"] and set(report["consumers"]) == {"pnpm", "npm"})
    require(hashlib.sha512(archive).hexdigest() == command["digest"] == package["sha512"])
    try:
        verify_consumers(report)
    except (TypeError, ValueError, KeyError, AttributeError):
        raise ReleaseError("消费记录无法核验") from None
    try:
        actual = scan(archive, local_terms())
    except Exception:
        raise ReleaseError("候选包本机复验未通过") from None
    require(actual == package)
    require(rescan["passed"] is True and rescan["package"] == package)
    require(isinstance(approval, dict) and approval.get("approved") is True)
    package_at = timestamp(report["checkedAt"])
    supply_at = timestamp(supply["checkedAt"])
    rescan_at = timestamp(rescan["checkedAt"])
    require(package_at <= supply_at <= timestamp(run["jobs"]["workspace"]["completedAt"]) <= rescan_at
            <= timestamp(approval["approvedAt"]) <= now)
    for name, checked in (("package", package_at), ("supply", supply_at), ("rescan", rescan_at)):
        expires = min(expires, checked + timestamp(policy.get("maxAge", {}).get(name)))
    require(now < expires)
    require(approval["evidence"] == fingerprint([command, policy, run, report, rescan]))
    return expires


def handoff(command, policy, run, archive, now):
    require(command["kind"] == "static")
    expires = verify(policy, run, command, now)
    verify_static(archive, command["digest"], command["sha"])
    return expires


def activate(store, command, archive, trusted_records, current, operation_id, clock=time.time):
    """Re-read policy and CI state at activation. Do not trust records in a request."""
    def authorize():
        policy, run = trusted_records()
        require(current() and policy["version"] == command.get("policy"))
        expires = handoff(command, policy, run, archive, int(clock()))
        require(command.get("expires") == expires)

    require(isinstance(operation_id, str) and operation_id and operation_id == command.get("run"))
    # A pending recovery never depends on continuing approval of the faulty build.
    store.resume_recovery(operation_id, command["sha"], current)
    authorize()
    store.deploy(command["sha"], command["digest"], io.BytesIO(archive),
                 operation_id=operation_id, authorize=authorize, recovery_allowed=current)

"""在独立受审检出中核对 GitHub 的静态发布证据，仅使用只读接口。"""

import datetime
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time

from .evidence import fingerprint, handoff, require
from .release import ReleaseError


WORKFLOW = ".github/workflows/production.yml"
REQUIRED = {"quality / workspace", "quality / compatibility", "static-build"}
# 独立策略可以增加检查入口。三个工作流和关键验证程序始终参与比对。
PROTECTED = {
    WORKFLOW, ".github/workflows/check-dev.yml", ".github/workflows/check-production.yml",
    "package.json", "pnpm-workspace.yaml", "pnpm-lock.yaml", ".node-version", "playwright.config.ts",
    "eslint.config.mjs", "tsconfig.json", "stylelint.config.mjs", "knip.json", "prettier.config.mjs",
    "lint-staged.config.mjs", "commitlint.config.cjs", ".cz-config.cjs", ".prettierignore",
    "ops/check_integration.py", "ops/check_index.py", "ops/evidence.py", "ops/workflow_gate.py",
    "tooling/workspace.mjs", "tooling/boundaries.mjs", "tooling/version.mjs", "tooling/consume.mjs",
    "tooling/package-consumer.mjs", "ops/check_ui_version.py",
    "packages/eslint-plugin/index.mjs", "packages/eslint-config/index.mjs",
    "packages/eslint-config/exceptions.mjs", "packages/eslint-plugin/roles.mjs",
    "packages/eslint-plugin/policy.mjs", "packages/eslint-plugin/symbols.mjs",
    "packages/eslint-plugin/diagnostics.mjs", "packages/eslint-plugin/modules.mjs",
    "packages/eslint-plugin/runtime.mjs", "packages/eslint-plugin/state.mjs",
    "packages/eslint-plugin/server.mjs", "packages/eslint-plugin/inputs.mjs",
    "packages/eslint-plugin/options.mjs", "packages/typescript-config/base.json",
    "packages/stylelint-config/index.mjs", "packages/ui/vite.config.ts",
    "ops/build.py", "ops/static_build.py", "ops/release.py",
    "ops/check_commit.py", "ops/commit-types.json", "ops/check_privacy.py", "ops/check_push.py",
    "ops/check_package.py", "ops/check_visual.py", "tooling/browser.mjs", "tooling/zoom.mjs",
    "tooling/package-check.mjs", "tooling/supply.mjs", "e2e/capture.ts", "e2e/production.spec.ts", "e2e/visual.ts",
    "e2e/lab.spec.ts", "e2e/common.ts", "e2e/navigation.ts", "e2e/chunks.ts", "e2e/resources.ts",
    "apps/api/test/probes.integration.test.ts", "apps/api/test/upgrade.integration.test.ts",
    "apps/api/test/postgres.ts", "packages/test-postgres/src/index.ts", "packages/motion/vite.config.ts",
    "apps/web/vite.config.ts", "apps/web/src/navigation-lab.tsx", "apps/web/src/RequiredPage.ts",
    "apps/api/package.json", "apps/api/scripts/contract.ts", "apps/api/scripts/history.ts",
    "apps/api/scripts/compatibility.ts", "apps/api/test/migration.ts", "apps/api/test/postgres.integration.test.ts",
}

# 由受审检出选择检查范围。新增入口也参与指纹，防止同名命令改走未核对的路径。
CHECK_ROOTS = (".github/", ".changeset/", ".husky/", ".githooks/", "ops/", "tooling/", "tests/", "e2e/",
               "packages/eslint-", "packages/stylelint-config/", "packages/typescript-config/",
               "packages/test-postgres/")
CHECK_STEPS = {
    "quality / workspace": {"检查全部提交说明与隐私", "准备隔离测试环境", "工作区、真实数据库、供应链与独立消费",
                            "浏览器回归", "检查受管理文件未被自动改写"},
    "quality / compatibility": {"独立核对受审契约与迁移历史"},
    "static-build": {"检出提交和完整历史", "检查提交规范和隐私", "构建并仅打包公开的健康检查页和版本文件",
                     "暂存本次运行的静态包"},
}


def check_input(path):
    if path.startswith(CHECK_ROOTS):
        return True
    if "/" not in path:
        return path.endswith((".mjs", ".cjs", ".js", ".ts", ".json", ".yaml", "rc"))
    return bool(re.match(r"^(apps|packages)/[^/]+/((test|tests|scripts|fixtures)/|[^/]+\.(ts|js|mjs|cjs|json)$)", path))


def timestamp(iso):
    date = datetime.datetime.fromisoformat(iso.replace("Z", "+00:00"))
    require(date.tzinfo is not None)
    return int(date.timestamp())


def rules(tree, protected):
    """比较完整工作流和受审验证入口，不能仅凭作业显示名称放行。"""
    require(tree["truncated"] is False)
    paths = set(protected) | PROTECTED
    files = {}
    for item in tree["tree"]:
        path = item["path"]
        if path in paths or (item["type"] != "tree" and check_input(path)):
            require(path not in files and item["type"] == "blob" and item["mode"] in ("100644", "100755"))
            require(re.fullmatch("[0-9a-f]{40}", item["sha"]))
            files[path] = (item["mode"], item["sha"])
    require(paths <= files.keys())
    return fingerprint(files)


def decision(env, policy, get, data, now):
    repo, sha, run_id, attempt = (env["GITHUB_" + key]
                                  for key in ("REPOSITORY", "SHA", "RUN_ID", "RUN_ATTEMPT"))
    require(policy["version"] == env["POLICY"] != sha)
    require(policy["contract"] == env["BASELINE"] != sha and re.fullmatch("[0-9a-f]{40}", env["BASELINE"]))
    require(policy["branch"] == "main" and policy["workflow"] == WORKFLOW)
    require(policy["required"].keys() == REQUIRED and policy["protected"])
    require(get("git/ref/heads/main")["object"]["sha"] == sha)
    path = "actions/runs/" + run_id
    source = get(path)
    require(source["repository"]["full_name"] == source["head_repository"]["full_name"] == repo)
    require(str(source["id"]) == run_id and source["head_sha"] == sha and source["head_branch"] == "main")
    require(source["event"] == env["GITHUB_EVENT_NAME"] and source["event"] in ("push", "workflow_dispatch"))
    require(source["path"] == WORKFLOW)
    recent = get("actions/workflows/production.yml/runs?branch=main&per_page=1")
    latest = recent["workflow_runs"][0]
    require(latest["id"] == source["id"] and latest["run_attempt"] == source["run_attempt"])
    results = get(f"{path}/attempts/{attempt}/jobs?per_page=100")
    require(results["total_count"] == len(results["jobs"]))
    jobs = {}
    for job in results["jobs"]:
        name = job["name"]
        if name in REQUIRED:
            require(name not in jobs and job["status"] == "completed")
            require(str(job["run_id"]) == run_id and str(job["run_attempt"]) == attempt and job["head_sha"] == sha)
            steps = job.get("steps")
            require(isinstance(steps, list))
            for expected in CHECK_STEPS[name]:
                matching = [step for step in steps if step["name"] == expected]
                require(len(matching) == 1 and matching[0]["status"] == "completed"
                        and matching[0]["conclusion"] == "success")
            jobs[name] = dict(completedAt=timestamp(job["completed_at"]), conclusion=job["conclusion"])
    name = f"site-{sha}-{attempt}"
    artifacts = get(f"{path}/artifacts?name={name}&per_page=100")
    require(artifacts["total_count"] == len(artifacts["artifacts"]) == 1)
    artifact = artifacts["artifacts"][0]
    require(artifact["name"] == name and artifact["expired"] is False
            and str(artifact["id"]) == env["ARTIFACT_ID"])
    tree = get(f"git/commits/{sha}")["tree"]["sha"]
    workflow_digest = rules(get(f"git/trees/{tree}?recursive=1"), policy["protected"])
    command = dict(kind="static", repository=repo, sha=sha, run=run_id, attempt=attempt, digest=env["SHA256"])
    run = dict(repository=repo, sha=source["head_sha"], branch=source["head_branch"], event=source["event"],
               workflow=source["path"], workflowDigest=workflow_digest, run=str(source["id"]),
               attempt=str(source["run_attempt"]), policy=env["POLICY"], latest=True, jobs=jobs,
               artifactExpiresAt=timestamp(artifact["expires_at"]), digest=env["SHA256"],
               exceptions={key: row["scope"] for key, row in policy["exceptions"].items()})
    return handoff(command, policy, run, data, now)


def main():
    env = os.environ
    version = subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
    require(version == env["POLICY"])
    policy = json.loads(Path("ops/static-policy.json").read_text())
    policy["version"] = version

    def get(path):
        output = subprocess.check_output(["gh", "api", f"repos/{env['GITHUB_REPOSITORY']}/{path}"],
                                         stderr=subprocess.DEVNULL, timeout=30)
        return json.loads(output)

    archive = Path(env["RUNNER_TEMP"]) / "incoming" / "site.tar.gz"
    require(archive.is_file() and not archive.is_symlink())
    expires = decision(env, policy, get, archive.read_bytes(), int(time.time()))
    require(int(time.time()) < expires)
    print(f"expires={expires}")
    print(f"policy={version}")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ReleaseError, ValueError, KeyError, TypeError, AttributeError, IndexError,
            subprocess.SubprocessError):
        sys.exit("无法核实发布授权、证据或静态产物，已停止。")

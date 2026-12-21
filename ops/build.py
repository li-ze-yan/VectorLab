"""Build the static health page for a specific Git commit."""

import argparse
from pathlib import Path
import re
import shutil


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("sha")
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    if not re.fullmatch(r"[0-9a-f]{40}", args.sha):
        parser.error("expected a 40-character lowercase Git commit SHA")

    source = Path(__file__).resolve().parents[1] / "site"
    output = args.output.resolve()
    if output == source or source in output.parents:
        parser.error("output must be outside site/")
    if output.exists() and (not output.is_dir() or any(output.iterdir())):
        parser.error("output must be a new or empty directory")
    if source.is_symlink() or any(p.is_symlink() for p in source.rglob("*")):
        parser.error("site/ must not contain symbolic links")

    page = (source / "index.html").read_text(encoding="utf-8")
    if "__COMMIT_SHA__" not in page or "__SHORT_SHA__" not in page:
        parser.error("missing revision placeholders in site/index.html")
    page = page.replace("__COMMIT_SHA__", args.sha).replace("__SHORT_SHA__", args.sha[:12])
    shutil.copytree(source, output, dirs_exist_ok=True)
    (output / "index.html").write_text(page, encoding="utf-8")
    (output / "version.txt").write_text(args.sha + "\n", encoding="ascii")


if __name__ == "__main__":
    main()

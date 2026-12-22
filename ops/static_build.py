"""只打包已生成的两份静态文件，标准输出用于 CI 摘要传递。"""

import os
from pathlib import Path

from .release import package_static


if __name__ == "__main__":
    archive, digest = package_static(Path("dist"), os.environ["GITHUB_SHA"])
    Path("site.tar.gz").write_bytes(archive)
    print(digest)

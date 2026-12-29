import json
import sys
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

root, archive = map(Path, sys.argv[1:])
files = sorted(set(json.load(sys.stdin)) - {"package.json"})

# 从离线安装后的 npm 包生成 ZIP，固定时间、顺序和权限，保证重跑时摘要一致。
with ZipFile(archive, "w") as package:
    for name in files:
        entry = ZipInfo(f"{archive.stem}/{name}", date_time=(1980, 1, 1, 0, 0, 0))
        entry.create_system = 3
        entry.external_attr = 0o100644 << 16
        package.writestr(entry, (root / name).read_bytes(), compress_type=ZIP_DEFLATED)

with ZipFile(archive) as package:
    for name in files:
        if package.read(f"{archive.stem}/{name}") != (root / name).read_bytes():
            raise ValueError(f"ZIP file differs: {name}")

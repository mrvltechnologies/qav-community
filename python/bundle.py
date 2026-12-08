"""Copy the canonical Node.js application from the repository root into the Python package (build step).

The Node.js sources are the single source of truth; nothing under python/src/qav_community/app is committed.
Usage: python python/bundle.py   (run from the repository root)
"""
import json
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PY = ROOT / "python"
DEST = PY / "src" / "qav_community" / "app"
APP_DIRS = ["bin", "src", "public", "examples"]
FILES = ["package.json"]


def version_triplet() -> dict:
    node = json.loads((ROOT / "package.json").read_text())["version"]
    toml = next(l for l in (PY / "pyproject.toml").read_text().splitlines() if l.startswith("version"))
    py = toml.split('"')[1]
    init = next(l for l in (PY / "src/qav_community/__init__.py").read_text().splitlines() if l.startswith("__version__")).split('"')[1]
    return {"npm": node, "pyproject": py, "__init__": init}


def main() -> int:
    v = version_triplet()
    if len(set(v.values())) != 1:
        print(f"version mismatch: {v}", file=sys.stderr)
        return 1
    if DEST.exists():
        shutil.rmtree(DEST)
    DEST.mkdir(parents=True)
    ignore = shutil.ignore_patterns("data", "data-demo", ".DS_Store", "*.tmp")
    for d in APP_DIRS:
        shutil.copytree(ROOT / d, DEST / d, ignore=ignore)
    for f in FILES:
        shutil.copy2(ROOT / f, DEST / f)
    for f in ["LICENSE", "NOTICE.md"]:
        shutil.copy2(ROOT / f, PY / f)
    print(f"bundled QAV {v['npm']} into {DEST}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

"""Runs the bundled QAV Community (Node.js) application. Nothing is downloaded or fetched at run time."""
from __future__ import annotations

import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

MIN_NODE_MAJOR = 20
APP = Path(__file__).resolve().parent / "app" / "bin" / "qav.mjs"


def find_node() -> str:
    node = os.environ.get("QAV_NODE") or shutil.which("node")
    if not node:
        raise SystemExit(
            f"QAV Community needs Node.js {MIN_NODE_MAJOR} or newer, which was not found on PATH.\n"
            "Install it from https://nodejs.org/ (or set QAV_NODE to the node executable) and run again."
        )
    try:
        out = subprocess.run([node, "--version"], capture_output=True, text=True, timeout=15, check=True).stdout
    except (OSError, subprocess.SubprocessError) as exc:
        raise SystemExit(f"Could not run {node!r} --version: {exc}")
    m = re.match(r"v(\d+)\.", out.strip())
    if not m or int(m.group(1)) < MIN_NODE_MAJOR:
        raise SystemExit(f"QAV Community needs Node.js {MIN_NODE_MAJOR}+; found {out.strip() or 'unknown'} at {node}.")
    return node


def main(argv: list[str] | None = None) -> int:
    args = sys.argv[1:] if argv is None else argv
    if not APP.is_file():
        raise SystemExit("The bundled QAV application is missing; this installation is incomplete. Reinstall qav-community.")
    node = find_node()
    try:
        return subprocess.call([node, str(APP), *args])
    except KeyboardInterrupt:
        return 130


if __name__ == "__main__":
    raise SystemExit(main())

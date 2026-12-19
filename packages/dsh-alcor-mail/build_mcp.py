"""Freeze the embedded mail service for Alcor on macOS."""

import argparse
import os
from pathlib import Path
import subprocess
import sys

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--dist-dir", type=Path, default=Path("dist"))
    parser.add_argument("--build-dir", type=Path)
    args = parser.parse_args()
    root = Path(__file__).resolve().parent
    build = args.build_dir.resolve() if args.build_dir else root / "build"
    build_env = {**os.environ, "PYINSTALLER_CONFIG_DIR": str(build / "cache")}
    if sys.platform != "darwin" or os.uname().machine != "arm64":
        raise SystemExit("The embedded mail service requires macOS on Apple Silicon.")
    subprocess.run(
        [
            sys.executable,
            "-m",
            "PyInstaller",
            "--noconfirm",
            "--clean",
            "--onedir",
            "--name",
            "email-mcp",
            "--distpath",
            str(args.dist_dir.resolve()),
            "--workpath",
            str(build / "work"),
            "--specpath",
            str(build),
            "--paths",
            str(root),
            "--collect-submodules",
            "mcp.server.lowlevel",
            "--collect-submodules",
            "mcp.shared",
            "--collect-data",
            "email_mcp",
            "--exclude-module",
            "pytest",
            "--exclude-module",
            "numpy",
            "--exclude-module",
            "torch",
            str(root / "mcp_server.py"),
        ],
        check=True,
        cwd=root,
        env=build_env,
    )

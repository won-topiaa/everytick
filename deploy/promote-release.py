#!/usr/bin/env python3
"""Atomically swap a validated staging directory with its reserved release link."""
import ctypes
import os
from pathlib import Path
import re
import sys


def promote(staging, release):
    staging, release = Path(staging), Path(release)
    if staging.parent != release.parent or not staging.name.startswith(".pending."):
        raise ValueError("Staging and release must be siblings in the releases directory.")
    if not re.fullmatch(r"[0-9]{14}", release.name):
        raise ValueError("Invalid release ID.")
    if staging.is_symlink() or not staging.is_dir():
        raise ValueError("Staging must be a real directory.")
    if not release.is_symlink() or os.readlink(release) != release.name:
        raise ValueError("The release reservation is not the expected link.")
    libc = ctypes.CDLL(None, use_errno=True)
    source, destination = os.fsencode(staging), os.fsencode(release)
    if sys.platform.startswith("linux") and hasattr(libc, "renameat2"):
        result = libc.renameat2(-100, source, -100, destination, 2)
    elif sys.platform == "darwin" and hasattr(libc, "renamex_np"):
        result = libc.renamex_np(source, destination, 2)
    else:
        raise RuntimeError("Atomic release exchange is unavailable on this platform.")
    if result:
        error = ctypes.get_errno()
        raise OSError(error, os.strerror(error))


if __name__ == "__main__":
    try:
        if len(sys.argv) != 3:
            raise ValueError("Expected staging and release paths.")
        promote(sys.argv[1], sys.argv[2])
    except (OSError, ValueError, RuntimeError) as error:
        print(f"Release promotion refused: {error}", file=sys.stderr)
        sys.exit(1)

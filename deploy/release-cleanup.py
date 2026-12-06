#!/usr/bin/env python3
"""Report old release paths for review. This tool never deletes anything."""
import argparse
import os
from pathlib import Path
import re
import sys

BASE = Path("/opt/everytick")
RELEASE_ID = re.compile(r"[0-9]{14}\Z")


def candidates(base, previous):
    if not RELEASE_ID.fullmatch(previous):
        raise ValueError("The previous release ID must contain exactly 14 digits.")
    if base.is_symlink() or not base.is_dir():
        raise ValueError("The deployment root must be a real directory.")
    base = base.resolve(strict=True)
    releases = base / "releases"
    if releases.is_symlink() or not releases.is_dir() or os.path.ismount(releases):
        raise ValueError("The releases directory must be a real, unmounted directory.")
    current_link = base / "current"
    if not current_link.is_symlink():
        raise ValueError("The current release link is missing.")
    current = current_link.resolve(strict=True)
    if current.parent != releases or not RELEASE_ID.fullmatch(current.name):
        raise ValueError("The current release is outside the releases directory.")
    found = []
    with os.scandir(releases) as entries:
        for entry in entries:
            if not RELEASE_ID.fullmatch(entry.name):
                continue
            if not entry.is_dir(follow_symlinks=False) or os.path.ismount(entry.path):
                raise ValueError(f"Release {entry.name} is not a real, unmounted directory.")
            found.append((entry.stat(follow_symlinks=False).st_mtime_ns, entry.name))
    names = {name for _, name in found}
    if current.name not in names or previous not in names:
        raise ValueError("Both current and previous releases must exist.")
    protected = {name for _, name in sorted(found, reverse=True)[:3]} | {current.name, previous}
    if current_link.resolve(strict=True) != current:
        raise ValueError("The current release changed during inspection; retry.")
    return [str(releases / name) for _, name in sorted(found, reverse=True) if name not in protected]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--previous", required=True, help="Rollback release ID to protect")
    args = parser.parse_args()
    try:
        paths = candidates(BASE, args.previous)
    except (OSError, ValueError) as error:
        print(f"Release inspection refused: {error}", file=sys.stderr)
        return 1
    print("Review-only snapshot; no files were deleted. Recheck all state before any separate cleanup.")
    for path in paths:
        print(path)
    if not paths:
        print("No older release candidates.")
    return 0


if __name__ == "__main__":
    sys.exit(main())

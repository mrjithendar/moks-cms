#!/usr/bin/env python3
"""Release guard for ci-moks-cms.yml (D-362): only the newest commit of the default branch is released, and an
image's :latest never moves to a commit older than the one it holds.

  python3 scripts/release-guard.py newest --release <sha> --tip <sha>
      Is the commit this run would release still the newest commit of the default branch? If a newer merge exists,
      its own run releases it (and everything before it), so this run releases nothing.

  python3 scripts/release-guard.py publish --release <sha> --live <sha or "">          (run inside a full clone)
      May :latest move from the commit it holds now (--live, from scripts/published-sha.sh) to --release? Only when
      the live commit is --release itself or one of its ancestors. A live commit that is newer than --release, or on
      another line of history, is never replaced. A live commit that cannot be read, or is not in this clone, says
      nothing about order, so the release goes ahead as before (with a reason that says so).

Prints `<mode>=true|false` and `reason=<one line>` on stdout, ready for $GITHUB_OUTPUT. Exits 0 for either answer,
2 for a usage error. Standard library only. GIT overrides the git binary. Tests: scripts/tests/test_release_guard.py.
"""
from __future__ import annotations

import argparse
import os
import re
import subprocess
import sys
from typing import Callable

SHA = re.compile(r"^[0-9a-f]{40}$")

# (older, newer) -> True when older is newer itself or an ancestor of it; None when git cannot tell.
IsAncestor = Callable[[str, str], "bool | None"]


def git_is_ancestor(older: str, newer: str) -> bool | None:
    git = os.environ.get("GIT", "git")
    known = subprocess.run([git, "cat-file", "-e", f"{older}^{{commit}}"], capture_output=True, check=False)
    if known.returncode != 0:
        return None
    result = subprocess.run([git, "merge-base", "--is-ancestor", older, newer], capture_output=True, check=False)
    if result.returncode in (0, 1):
        return result.returncode == 0
    return None


def decide_newest(release: str, tip: str) -> tuple[bool, str]:
    if not SHA.match(tip):
        return True, "the newest commit of the default branch could not be read, so this run releases its own commit"
    if release == tip:
        return True, f"{release[:7]} is the newest commit of the default branch"
    return False, (
        f"{release[:7]} is no longer the newest commit of the default branch ({tip[:7]} is): the run for the newer "
        "merge releases it, with this commit's changes, so this run releases nothing"
    )


def decide_publish(release: str, live: str, is_ancestor: IsAncestor) -> tuple[bool, str]:
    if not SHA.match(live):
        return True, "the commit of :latest could not be read, so :latest moves to this release"
    if live == release:
        return True, f":latest already holds {release[:7]}; it is set again to the same commit"
    order = is_ancestor(live, release)
    if order is None:
        return True, f"the commit of :latest ({live[:7]}) is not in this clone, so :latest moves to this release"
    if order:
        return True, f":latest moves forward from {live[:7]} to {release[:7]}"
    if is_ancestor(release, live):
        return False, f":latest holds {live[:7]}, which is newer than {release[:7]}; it stays where it is"
    return False, f":latest holds {live[:7]}, which is not an ancestor of {release[:7]}; it stays where it is"


def main(argv: list[str] | None = None, is_ancestor: IsAncestor = git_is_ancestor) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = parser.add_subparsers(dest="mode", required=True)
    newest = sub.add_parser("newest")
    newest.add_argument("--release", required=True)
    newest.add_argument("--tip", default="")
    publish = sub.add_parser("publish")
    publish.add_argument("--release", required=True)
    publish.add_argument("--live", default="")
    args = parser.parse_args(argv)
    release = args.release.strip().lower()
    if not SHA.match(release):
        print(f"--release must be a 40-character commit, not {args.release!r}", file=sys.stderr)
        return 2
    if args.mode == "newest":
        ok, reason = decide_newest(release, args.tip.strip().lower())
    else:
        ok, reason = decide_publish(release, args.live.strip().lower(), is_ancestor)
    print(f"{args.mode}={'true' if ok else 'false'}")
    print(f"reason={reason}")
    return 0


if __name__ == "__main__":
    sys.exit(main())

"""python -m app.skill_registry validate | list | lock

    validate   every skill, the lock file and the assignments; exit 1 on any error
    list       each skill: version, task kinds, dependencies, the profiles that use it
    lock       rewrite app/data/skills.lock.json from the files (refuses a changed skill whose version was not raised)
"""

from __future__ import annotations

import sys

from . import lock as lock_mod
from .package import discover
from .registry import SkillRegistry


def main(argv: list[str]) -> int:
    cmd = argv[0] if argv else "validate"
    if cmd == "lock":
        packages, issues, _ = discover()
        for i in issues:
            print(f"{i.severity}: {i.skill or '-'}: {i.code}: {i.message}", file=sys.stderr)
        try:
            written = lock_mod.write(packages)
        except lock_mod.LockError as e:
            print(f"error: {e}", file=sys.stderr)
            return 1
        print(f"locked {len(written)} skill(s) in {lock_mod.LOCK_PATH.name}")
        return 1 if any(i.severity == "error" for i in issues) else 0
    reg = SkillRegistry()
    if cmd == "list":
        for name in reg.found:
            pkg = reg.packages.get(name)
            users = [p.key for p in reg.profiles if any(s.name == name for s in p.skills)]
            if pkg is None:
                print(f"{name}  INVALID  profiles: {', '.join(users) or '-'}")
            else:
                print(f"{pkg.ref}  tasks: {' '.join(sorted(pkg.task_kinds))}  requires: {' '.join(pkg.requires) or '-'}  profiles: {', '.join(users) or '-'}  {len(pkg.instructions)} chars")
        return 0
    if cmd == "validate":
        for i in reg.issues:
            where = i.skill or "-"
            if i.profile:
                where = f"{i.profile}/{where}"
            print(f"{i.severity}: {where}: {i.code}: {i.message}")
        print(f"{len(reg.packages)} of {len(reg.found)} skill(s) valid, {len(reg.profiles)} profile(s)" + ("" if reg.valid else ", with errors"))
        return 0 if reg.valid else 1
    print(__doc__, file=sys.stderr)
    return 2


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))

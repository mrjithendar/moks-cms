"""One skill package: a directory `app/data/skills/<name>/` holding SKILL.md (the Agent Skills standard that CrewAI
1.15 implements in `crewai.skills`) and, optionally, `references/*.md`.

Parsing is CrewAI's own: `load_skill_metadata` (frontmatter → `SkillFrontmatter`, the directory name must equal the
skill name) and `load_skill_resources` (the body and the resource catalogue). On top of the standard this registry
requires, in `metadata` (string values, as the standard allows):

    version     semantic version X.Y.Z, bumped whenever the files change (the lock file enforces it, lock.py)
    task-kinds  space-separated TASK_KINDS: the kinds of task the skill is relevant to (registry.py picks by them)
    requires    optional, space-separated names of skills this one builds on (loaded with it, never alone)
    owner       optional, the team that maintains it

and in the body one `## <section>` heading for each of REQUIRED_SECTIONS.

What an agent gets (`instructions`) is the SKILL.md body followed by each reference file under a `## Reference:`
heading: the crews' agents have no file tool, so a reference they could not read would be dead weight. Only
`references/*.md` is allowed next to SKILL.md: `scripts/` and `assets/` would imply code execution or binary
material, which the crews never have (D-57).

`sha256` covers every file of the package (path and bytes), so any change to a skill shows up as a new hash.
"""

from __future__ import annotations

import hashlib
import re
from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

DATA_DIR = Path(__file__).resolve().parents[1] / "data"
SKILLS_DIR = DATA_DIR / "skills"
SKILL_FILE = "SKILL.md"

REQUIRED_SECTIONS: tuple[str, ...] = (
    "Purpose",
    "Activation criteria",
    "Required inputs",
    "Execution instructions",
    "Constraints",
    "Expected output",
    "Error and escalation conditions",
)
# What a crew run says it is doing (run tag `task:<kind>`), and what a skill says it is for (metadata task-kinds).
TASK_KINDS: frozenset[str] = frozenset(
    {
        "research",
        "fact-check",
        "strategy",
        "planning",
        "writing",
        "revision",
        "seo",
        "internal-linking",
        "image",
        "diagram",
        "visual-audit",
        "quality-review",
        "performance-analysis",
        "reporting",
        # D-346: the writer's content formats (app/flows/writing.py) tag the parts they need.
        "architecture",
        "examples",
        "troubleshooting",
    }
)
SEMVER_RE = re.compile(r"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$")
NAME_RE = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
_SKILL_TAG_RE = re.compile(r"</?\s*skill\b", re.I)  # the <skill> block boundary CrewAI renders stays ours
MAX_RENDERED = 8000  # = app/crews/skills.py MAX_INSTRUCTIONS: one skill in an agent's system prompt
MAX_REFERENCES = 4
ALLOWED_DIRS = frozenset({"references"})


@dataclass(frozen=True)
class Issue:
    """Something wrong with a skill, the lock file or the assignments. `error` keeps the skill (or the profile's use of
    it) from loading; `warning` is reported only."""

    code: str
    message: str
    skill: str | None = None
    profile: str | None = None
    severity: str = "error"

    def as_dict(self) -> dict[str, Any]:
        return {k: v for k, v in {"code": self.code, "message": self.message, "skill": self.skill, "profile": self.profile, "severity": self.severity}.items() if v is not None}


@dataclass(frozen=True)
class SkillPackage:
    """A valid, loaded skill. Frozen: nothing that holds one can change what an agent will be told."""

    name: str
    description: str
    version: str
    sha256: str
    path: Path
    instructions: str
    task_kinds: frozenset[str]
    requires: tuple[str, ...] = ()
    owner: str = ""
    references: tuple[str, ...] = ()

    @property
    def ref(self) -> str:
        return f"{self.name}@{self.version}"

    def summary(self) -> dict[str, Any]:
        return {
            "name": self.name,
            "description": self.description,
            "version": self.version,
            "sha256": self.sha256,
            "task_kinds": sorted(self.task_kinds),
            "requires": list(self.requires),
            "owner": self.owner or None,
            "references": list(self.references),
            "chars": len(self.instructions),
        }


def version_key(version: str) -> tuple[int, int, int]:
    m = SEMVER_RE.match(version)
    if not m:
        raise ValueError(f"not a semantic version: {version!r}")
    return int(m.group(1)), int(m.group(2)), int(m.group(3))


def package_files(skill_dir: Path) -> list[Path]:
    """The package's files. Hidden files (.DS_Store and the like) and caches never reach an agent, so they are not part
    of the package or its hash."""
    return sorted(p for p in skill_dir.rglob("*") if p.is_file() and not any(part.startswith(".") or part == "__pycache__" for part in p.relative_to(skill_dir).parts))


def digest(skill_dir: Path) -> str:
    """sha256 over every file of the package: its path relative to the package, then its bytes."""
    h = hashlib.sha256()
    for f in package_files(skill_dir):
        h.update(f.relative_to(skill_dir).as_posix().encode())
        h.update(b"\0")
        h.update(f.read_bytes())
        h.update(b"\0")
    return h.hexdigest()


def _words(value: Any) -> list[str]:
    return [w for w in str(value or "").replace(",", " ").split() if w]


def _sections(body: str) -> set[str]:
    return {m.group(1).strip().lower() for m in re.finditer(r"^##\s+(.+?)\s*$", body, re.M)}


def load_package(skill_dir: Path) -> tuple[SkillPackage | None, list[Issue]]:
    """Parse and check one package. Returns the package only when it has no errors."""
    from crewai.skills.parser import load_skill_metadata, load_skill_resources

    name = skill_dir.name
    if not (skill_dir / SKILL_FILE).is_file():
        return None, [Issue("missing_skill_md", f"{skill_dir.name}/ has no {SKILL_FILE}", name)]
    try:
        skill = load_skill_resources(load_skill_metadata(skill_dir))
    except Exception as e:  # SkillParseError, pydantic ValidationError, the directory/name mismatch (ValueError)
        detail = " ".join(str(e).split())[:400]
        return None, [Issue("invalid_skill_md", f"{SKILL_FILE} could not be parsed: {detail}", name)]

    issues: list[Issue] = []
    meta = dict(skill.frontmatter.metadata or {})
    body = (skill.instructions or "").strip()

    version = str(meta.get("version") or "")
    if not SEMVER_RE.match(version):
        issues.append(Issue("invalid_version", f"metadata.version must be a semantic version like 1.0.0, not {version!r}", name))

    kinds = _words(meta.get("task-kinds"))
    if not kinds:
        issues.append(Issue("missing_task_kinds", "metadata.task-kinds must name at least one task kind", name))
    unknown = sorted(set(kinds) - TASK_KINDS)
    if unknown:
        issues.append(Issue("unknown_task_kind", f"unknown task kind(s) {', '.join(unknown)}; known: {', '.join(sorted(TASK_KINDS))}", name))

    requires = tuple(dict.fromkeys(_words(meta.get("requires"))))
    for dep in requires:
        if dep == name:
            issues.append(Issue("invalid_dependency", "a skill cannot require itself", name))
        elif not NAME_RE.match(dep):
            issues.append(Issue("invalid_dependency", f"requires {dep!r}, which is not a skill name", name))

    have = _sections(body)
    missing = [s for s in REQUIRED_SECTIONS if s.lower() not in have]
    if missing:
        issues.append(Issue("missing_section", f"SKILL.md has no '## {missing[0]}' section" + (f" (and {len(missing) - 1} more)" if len(missing) > 1 else ""), name))

    resources = skill.resource_files or {}
    extra: list[str] = sorted(str(d) for d, files in resources.items() if files and d not in ALLOWED_DIRS)
    for p in package_files(skill_dir):
        rel = p.relative_to(skill_dir)
        if rel.as_posix() == SKILL_FILE:
            continue
        if rel.parts[0] not in ALLOWED_DIRS or p.suffix != ".md" or len(rel.parts) != 2:
            extra.append(rel.as_posix())
    if extra:
        issues.append(Issue("unexpected_file", f"only {SKILL_FILE} and references/*.md may be in a skill: {', '.join(sorted(set(extra)))}", name))

    refs = sorted(f for f in resources.get("references", []) if f.endswith(".md") and "/" not in f)
    if len(refs) > MAX_REFERENCES:
        issues.append(Issue("too_many_references", f"{len(refs)} reference files; at most {MAX_REFERENCES}", name))
    parts = [body]
    for ref in refs:
        text = (skill.references_dir / ref).read_text(encoding="utf-8").strip()
        parts.append(f"## Reference: {ref.removesuffix('.md')}\n\n{text}")
    rendered = "\n\n".join(parts)

    if any(_SKILL_TAG_RE.search(t) for t in (rendered, skill.description)):
        issues.append(Issue("reserved_tag", "a skill may not contain <skill> tags: they delimit skills in the prompt", name))
    if len(rendered) > MAX_RENDERED:
        issues.append(Issue("too_long", f"{len(rendered)} characters with its references; at most {MAX_RENDERED}", name))

    if issues:
        return None, issues
    return (
        SkillPackage(
            name=skill.name,
            description=" ".join(skill.description.split()),
            version=version,
            sha256=digest(skill_dir),
            path=skill_dir,
            instructions=rendered,
            task_kinds=frozenset(kinds),
            requires=requires,
            owner=str(meta.get("owner") or ""),
            references=tuple(refs),
        ),
        [],
    )


def discover(root: Path = SKILLS_DIR) -> tuple[dict[str, SkillPackage], list[Issue], list[str]]:
    """Every package under `root` → (valid packages by name, issues, names of every skill directory found).

    Then the catalogue-wide checks: a dependency that is not a valid skill makes its dependent invalid, and so does a
    dependency cycle."""
    if not root.is_dir():
        return {}, [Issue("no_skills_dir", f"skills directory {root} does not exist")], []
    found: list[str] = []
    packages: dict[str, SkillPackage] = {}
    issues: list[Issue] = []
    for child in sorted(root.iterdir()):
        if not child.is_dir() or child.name.startswith((".", "_")):
            continue
        found.append(child.name)
        pkg, problems = load_package(child)
        issues += problems
        if pkg is not None:
            packages[pkg.name] = pkg

    # A dependency must be a valid skill; drop dependents until nothing changes (a chain of them goes too).
    changed = True
    while changed:
        changed = False
        for pkg in list(packages.values()):
            bad = [d for d in pkg.requires if d not in packages]
            if bad:
                why = "is not installed" if bad[0] not in found else "is not valid"
                issues.append(Issue("missing_dependency", f"requires {bad[0]}, which {why}", pkg.name))
                del packages[pkg.name]
                changed = True
    for cycle in _cycles(packages.values()):
        for n in cycle:
            issues.append(Issue("dependency_cycle", f"dependency cycle: {' → '.join([*cycle, cycle[0]])}", n))
            packages.pop(n, None)
    return packages, issues, found


def _cycles(packages: Iterable[SkillPackage]) -> list[list[str]]:
    graph = {p.name: list(p.requires) for p in packages}
    state: dict[str, int] = {}
    stack: list[str] = []
    out: list[list[str]] = []

    def visit(n: str) -> None:
        state[n] = 1
        stack.append(n)
        for d in graph.get(n, []):
            if state.get(d) == 1:
                out.append(stack[stack.index(d) :])
            elif d in graph and d not in state:
                visit(d)
        stack.pop()
        state[n] = 2

    for n in sorted(graph):
        if n not in state:
            visit(n)
    return out


def dependency_order(names: Iterable[str], packages: dict[str, SkillPackage]) -> list[str]:
    """`names` with every skill after the skills it requires (stable otherwise). Assumes no cycles (discover drops them)."""
    wanted = list(dict.fromkeys(names))
    keep = set(wanted)
    out: list[str] = []
    seen: set[str] = set()

    def place(n: str) -> None:
        if n in seen:
            return
        seen.add(n)
        pkg = packages.get(n)
        for d in pkg.requires if pkg else ():
            if d in keep:
                place(d)
        out.append(n)

    for n in wanted:
        place(n)
    return out

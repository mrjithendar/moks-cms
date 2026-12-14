"""Per-block lab markers, expected output, hidden setup/teardown and a negative control (KAN-125).

The syntax for authors is in docs/seo/LAB_BLOCK_MARKERS.md. In short, on a fence that has `verify="sandbox"|"k3s-ro"`:

- `lab="skip"` (or `ignore`): not sent to the lab; reported as skipped, never counted as verified.
- `lab="no_run"`: a syntax check only (bash -n, Python compile, terraform fmt -check and validate when init needs no
  download, JSON/YAML parse, node --check, gofmt -e).
- `lab="should_fail"` or `exit="0,2"`: the exit codes that pass (default 0).
- `env="KEY=value KEY2=value"`, `cwd="sub/dir"` (inside the run's folder), `timeout="20"` (seconds; it can only lower
  the lab's own limit, never raise it).
- Expected output: the fence right after it with `expect="exact"`, `expect="ellipsis"` (doctest style: `...` is any
  text, whitespace normalised) or `expect="regex"` (Python `re.search`, multiline; hidden from readers).

Hidden blocks (any language fence, sandbox only, never shown to readers): `lab="setup"` runs before each sandbox step,
`lab="teardown"` after it, `lab="check"` is the negative control: in one run it must fail before the steps and pass
after them.

Everything here is text: the command sent to the lab is a bash script built from the block, so the lab runner and its
safety rules are unchanged.
"""

from __future__ import annotations

import difflib
import re
import secrets
import shlex
from dataclasses import dataclass, field

FENCE_RE = re.compile(
    r"^(?P<indent>[ \t]*)(?P<fence>`{3,})(?P<lang>[A-Za-z0-9_+-]*)(?P<attrs>[^\n]*)\n(?P<code>[\s\S]*?)^(?P=indent)(?P=fence)[ \t]*$",
    re.M,
)
_LAB_ATTR_RE = re.compile(r'\blab\s*=\s*"(?P<val>[^"]*)"')
_EXIT_ATTR_RE = re.compile(r'\bexit\s*=\s*"(?P<val>[^"]*)"')
_ENV_ATTR_RE = re.compile(r'\benv\s*=\s*"(?P<val>[^"]*)"')
_CWD_ATTR_RE = re.compile(r'\bcwd\s*=\s*"(?P<val>[^"]*)"')
_TIMEOUT_ATTR_RE = re.compile(r'\btimeout\s*=\s*"(?P<val>[^"]*)"')
_EXPECT_ATTR_RE = re.compile(r'\bexpect\s*=\s*"(?P<val>[^"]*)"')
_VERIFY_ATTR_RE = re.compile(r'\bverify\s*=\s*"')
# Every attribute the lab reads; none of them is for readers.
STRIP_ATTRS_RE = re.compile(r'\s+(?:verify|capture|emulators|size|cluster|lab|exit|env|cwd|timeout|expect)\s*=\s*"[^"]*"')

FLAGS = frozenset({"skip", "ignore", "no_run", "should_fail"})
HIDDEN = frozenset({"setup", "teardown", "check"})
EXPECT_MODES = frozenset({"exact", "regex", "ellipsis"})
_ENV_KEY_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,63}$")
_CWD_RE = re.compile(r"^[A-Za-z0-9._/-]{1,120}$")

SHELL_LANGS = frozenset({"", "bash", "sh", "shell", "zsh"})
# no_run: the syntax check per fence language.
SYNTAX_LANGS = {
    **dict.fromkeys(("", "bash", "sh", "shell", "zsh"), "bash"),
    **dict.fromkeys(("python", "py", "python3"), "python"),
    **dict.fromkeys(("terraform", "hcl", "tf"), "terraform"),
    "json": "json",
    **dict.fromkeys(("yaml", "yml"), "yaml"),
    **dict.fromkeys(("javascript", "js", "mjs"), "javascript"),
    **dict.fromkeys(("go", "golang"), "go"),
}

SETUP_FAILED_RC = 97
CWD_FAILED_RC = 96
TIMEOUT_RC = 124
CHECK_LINE_RE = re.compile(r"^::lab-check (?P<when>before|after)=(?P<rc>\d+)$", re.M)


@dataclass(frozen=True)
class Expectation:
    mode: str  # exact | regex | ellipsis
    text: str


@dataclass(frozen=True)
class Markers:
    skip: bool = False
    no_run: bool = False
    should_fail: bool = False
    exit_codes: tuple[int, ...] = ()  # empty: 0 (or any non-zero with should_fail)
    env: tuple[tuple[str, str], ...] = ()
    cwd: str = ""
    timeout_s: int = 0
    expect: Expectation | None = None
    problems: tuple[str, ...] = field(default=())  # markers that were not understood, said in the flags

    @property
    def any(self) -> bool:
        return bool(self.skip or self.no_run or self.should_fail or self.exit_codes or self.env or self.cwd or self.timeout_s or self.expect)

    def passes(self, rc: int) -> bool:
        if self.exit_codes:
            return rc in self.exit_codes
        return rc != 0 if self.should_fail else rc == 0

    def wanted(self) -> str:
        if self.exit_codes:
            return "exit " + " or ".join(map(str, self.exit_codes))
        return "a failure (should_fail)" if self.should_fail else "exit 0"


def lab_words(attrs: str) -> list[str]:
    m = _LAB_ATTR_RE.search(attrs or "")
    return [w for w in re.split(r"[\s,]+", m.group("val").strip().lower()) if w] if m else []


def hidden_role(attrs: str) -> str:
    """'setup', 'teardown' or 'check' for a hidden block, else ''."""
    for w in lab_words(attrs):
        if w in HIDDEN:
            return w
    return ""


def parse_markers(attrs: str, expect: Expectation | None = None) -> Markers:
    """The markers of one verify block's fence attributes; unknown or invalid ones go into `problems`."""
    problems: list[str] = []
    words = lab_words(attrs)
    for w in words:
        if w not in FLAGS and w not in HIDDEN:
            problems.append(f'lab="{w}" is not a marker')
    exit_codes: list[int] = []
    if m := _EXIT_ATTR_RE.search(attrs or ""):
        for part in re.split(r"[\s,]+", m.group("val").strip()):
            if not part:
                continue
            if part.isdigit() and int(part) <= 255:
                exit_codes.append(int(part))
            else:
                problems.append(f'exit="{m.group("val")}" is not a list of exit codes (0 to 255)')
                exit_codes = []
                break
    env: list[tuple[str, str]] = []
    if m := _ENV_ATTR_RE.search(attrs or ""):
        for pair in m.group("val").split():
            key, sep, value = pair.partition("=")
            if sep and _ENV_KEY_RE.match(key):
                env.append((key, value))
            else:
                problems.append(f'env="{m.group("val")[:60]}": "{pair[:40]}" is not KEY=value')
    cwd = ""
    if m := _CWD_ATTR_RE.search(attrs or ""):
        val = m.group("val").strip().strip("/") if not m.group("val").strip().startswith("/") else m.group("val").strip()
        if val and _CWD_RE.match(val) and not val.startswith("/") and ".." not in val.split("/"):
            cwd = val
        else:
            problems.append(f'cwd="{m.group("val")[:60]}" must be a relative folder inside the run\'s folder')
    timeout_s = 0
    if m := _TIMEOUT_ATTR_RE.search(attrs or ""):
        val = m.group("val").strip().removesuffix("s")
        if val.isdigit() and int(val) > 0:
            timeout_s = int(val)
        else:
            problems.append(f'timeout="{m.group("val")[:20]}" is not a number of seconds')
    return Markers(
        skip="skip" in words or "ignore" in words, no_run="no_run" in words, should_fail="should_fail" in words,
        exit_codes=tuple(dict.fromkeys(exit_codes)), env=tuple(env), cwd=cwd, timeout_s=timeout_s, expect=expect,
        problems=tuple(problems),
    )


def expectation_after(body: str, end: int) -> tuple[Expectation | None, str]:
    """The expected-output fence right after a block (blank lines between at most): (expectation, problem)."""
    rest = (body or "")[end:]
    gap = re.match(r"[ \t]*\n(?:[ \t]*\n)*", rest)
    if not gap:
        return None, ""
    m = FENCE_RE.match(body, end + gap.end())
    if not m:
        return None, ""
    em = _EXPECT_ATTR_RE.search(m.group("attrs") or "")
    if not em:
        return None, ""
    mode = em.group("val").strip().lower()
    if mode not in EXPECT_MODES:
        return None, f'expect="{mode[:20]}" is not exact, regex or ellipsis'
    return Expectation(mode=mode, text=m.group("code") or ""), ""


def hidden_blocks(body: str) -> dict[str, list[str]]:
    """The hidden blocks' code by role, in the article's order."""
    out: dict[str, list[str]] = {r: [] for r in HIDDEN}
    for m in FENCE_RE.finditer(body or ""):
        role = hidden_role(m.group("attrs") or "")
        code = (m.group("code") or "").strip()
        if role and code:
            out[role].append(code)
    return out


def strip_for_readers(body: str) -> str:
    """The body readers get: hidden blocks and regex expectations removed, the lab's attributes taken off every fence."""

    def _clean(m: re.Match[str]) -> str:
        attrs = m.group("attrs") or ""
        em = _EXPECT_ATTR_RE.search(attrs)
        if hidden_role(attrs) or (em and em.group("val").strip().lower() == "regex"):
            return "\x00"
        attrs = STRIP_ATTRS_RE.sub("", attrs)
        return f"{m.group('indent')}{m.group('fence')}{m.group('lang')}{attrs}\n{m.group('code')}{m.group('indent')}{m.group('fence')}"

    out = FENCE_RE.sub(_clean, body or "")
    if "\x00" in out:
        # A removed block takes its blank lines with it, so no gap of three blank lines is left behind.
        out = re.sub(r"(?:\n[ \t]*)*\x00[ \t]*(?=\n|$)", "", out)
        out = out.replace("\x00", "")
    return out


# --- the script sent to the lab ---------------------------------------------------------------------------------


def _heredoc(var: str, code: str) -> str:
    tag = f"__LAB_{var.strip('_').upper()}_{secrets.token_hex(4)}__"
    return f"IFS= read -r -d '' {var} <<'{tag}' || true\n{code.rstrip()}\n{tag}\n"


def syntax_check(lang: str) -> str:
    """The bash lines that syntax-check `$__lab_step` for a fence language; '' when there is no check for it."""
    kind = SYNTAX_LANGS.get((lang or "").lower())
    if kind == "bash":
        return 'bash -n -c "$__lab_step" && echo "syntax ok (bash -n)"\n'
    if kind == "python":
        return "python3 -c 'import sys; compile(sys.argv[1], \"<block>\", \"exec\")' \"$__lab_step\" && echo \"syntax ok (python compile)\"\n"
    if kind == "json":
        return "python3 -c 'import json, sys; json.loads(sys.argv[1])' \"$__lab_step\" && echo \"syntax ok (json)\"\n"
    if kind == "yaml":
        return "python3 -c 'import sys, yaml; list(yaml.safe_load_all(sys.argv[1]))' \"$__lab_step\" && echo \"syntax ok (yaml)\"\n"
    if kind == "javascript":
        return '__lab_f=$(mktemp --suffix=.js); printf \'%s\\n\' "$__lab_step" > "$__lab_f"\nnode --check "$__lab_f" && echo "syntax ok (node --check)"\n'
    if kind == "go":
        return 'printf \'%s\\n\' "$__lab_step" | gofmt -e > /dev/null && echo "syntax ok (gofmt -e)"\n'
    if kind == "terraform":
        # validate needs `terraform init`; it is tried offline and skipped (said on stderr) when providers must download.
        return (
            '__lab_d=$(mktemp -d); printf \'%s\\n\' "$__lab_step" > "$__lab_d/main.tf"\n'
            'terraform -chdir="$__lab_d" fmt -check -diff || exit $?\n'
            'if terraform -chdir="$__lab_d" init -backend=false -input=false > /dev/null 2>&1; then\n'
            'terraform -chdir="$__lab_d" validate -no-color || exit $?\n'
            'else echo "lab: terraform validate skipped: init needs providers or modules from the internet" >&2; fi\n'
            'echo "syntax ok (terraform fmt -check)"\n'
        )
    return ""


def _hidden_fn(name: str, codes: list[str]) -> str:
    return f"{name}() {{\n" + "\n".join(c.rstrip() for c in codes) + "\n}\n"


def _setup_lines(setup: list[str]) -> str:
    if not setup:
        return ""
    # Any failing line fails the setup (set -e with an ERR trap), not only the last one.
    return (
        _hidden_fn("__lab_setup", setup)
        + "exec 3>&2; set -eE; trap '__lab_rc=$?; echo \"lab: the hidden setup block failed (exit $__lab_rc)\" >&3; tail -c 1500 \"$__lab_log\" >&3; "
        + f"exit {SETUP_FAILED_RC}' ERR\n"
        + '__lab_setup > "$__lab_log" 2>&1\ntrap - ERR; set +eE; exec 3>&-\n'
    )


def _teardown_lines(teardown: list[str]) -> str:
    if not teardown:
        return ""
    return _hidden_fn("__lab_teardown", teardown) + '__lab_teardown > "$__lab_log" 2>&1 || echo "lab: the hidden teardown block failed" >&2\n'


def _step_line(mk: Markers, limit_s: int) -> str:
    """Run `$__lab_step` in a subshell with the block's cwd, env and timeout."""
    parts = []
    if mk.cwd:
        q = shlex.quote(mk.cwd)
        parts.append(f"mkdir -p -- {q} && cd -- {q} || exit {CWD_FAILED_RC}; ")
    run = 'bash -c "$__lab_step"'
    if mk.env:
        run = "env " + " ".join(f"{k}={shlex.quote(v)}" for k, v in mk.env) + " " + run
    t = effective_timeout(mk, limit_s)
    if t:
        run = f"timeout -k 5 {t} " + run
    return f"( {''.join(parts)}{run} )\n"


def effective_timeout(mk: Markers, limit_s: int) -> int:
    """The block's own timeout when it is below the lab's limit; 0 = the lab's limit applies (never raised)."""
    return mk.timeout_s if mk.timeout_s and (not limit_s or mk.timeout_s < limit_s) else 0


def needs_script(mk: Markers, hidden: dict[str, list[str]], mode: str) -> bool:
    if mode != "sandbox":
        return False
    return bool(mk.no_run or mk.env or mk.cwd or mk.timeout_s or hidden.get("setup") or hidden.get("teardown"))


def step_script(code: str, lang: str, mk: Markers, hidden: dict[str, list[str]], limit_s: int) -> str:
    """The bash script for one sandbox step: setup (hidden, output kept out of the step's), the step with its markers
    (or its syntax check), teardown (hidden), and the step's exit code. Only the step prints to stdout."""
    if mk.no_run:
        check = syntax_check(lang)
        return "# lab: no_run, syntax check only\n" + _heredoc("__lab_step", code) + check
    return (
        '__lab_log=$(mktemp)\n'
        + _setup_lines(hidden.get("setup") or [])
        + _heredoc("__lab_step", code)
        + _step_line(mk, limit_s)
        + "__lab_rc=$?\n"
        + _teardown_lines(hidden.get("teardown") or [])
        + "exit $__lab_rc\n"
    )


def check_script(check: str, steps: list[tuple[str, Markers]], hidden: dict[str, list[str]], limit_s: int) -> str:
    """The negative control in one run: setup, the check (it must fail), every sandbox step in order, the check again
    (it must pass), teardown. Each check's exit code is a `::lab-check before=N` / `after=N` line on stdout."""
    out = ['__lab_log=$(mktemp)\n', _setup_lines(hidden.get("setup") or []), _heredoc("__lab_check", check)]
    out.append('( bash -c "$__lab_check" ) > /dev/null 2>&1; echo "::lab-check before=$?"\n')
    # The steps share one subshell, in order, so what one exports or a cd carries to the next (as in a reader's shell
    # and a KAN-126 session); a step with its own env or cwd runs in a nested subshell. A failing step does not stop
    # the others: the check after them says whether they reached the state it looks for.
    out.append("(\n")
    for code, mk in steps:
        out.append(_heredoc("__lab_step", code))
        if mk.env or mk.cwd:
            out.append(_step_line(Markers(env=mk.env, cwd=mk.cwd), 0).rstrip("\n") + " > /dev/null 2>&1\n")
        else:
            out.append('eval "$__lab_step" > /dev/null 2>&1\n')
    out.append(") > /dev/null 2>&1\n")
    out.append('( bash -c "$__lab_check" ) 2>&1 | tail -c 1500 >&2; echo "::lab-check after=${PIPESTATUS[0]}"\n')
    out.append(_teardown_lines(hidden.get("teardown") or []))
    out.append("exit 0\n")
    return "".join(out)


def check_results(stdout: str) -> dict[str, int]:
    return {m.group("when"): int(m.group("rc")) for m in CHECK_LINE_RE.finditer(stdout or "")}


# --- expected output -----------------------------------------------------------------------------------------------


def _lines(text: str) -> str:
    lines = [ln.rstrip() for ln in (text or "").replace("\r\n", "\n").split("\n")]
    while lines and not lines[0].strip():
        lines.pop(0)
    while lines and not lines[-1].strip():
        lines.pop()
    return "\n".join(lines)


def _ws(text: str) -> str:
    return " ".join((text or "").split())


def compare(exp: Expectation, stdout: str, similarity: float | None = None) -> tuple[bool, str, float | None]:
    """(matched, how, ratio). `similarity` is the owner's threshold (SEO_LAB_EXPECT_SIMILARITY): None = not used, the
    match is exact, regex or ellipsis only. Regex is never compared by similarity."""
    if exp.mode == "regex":
        try:
            return bool(re.search(exp.text.strip(), stdout or "", re.M)), "regex", None
        except re.error as e:
            return False, f"regex error: {e}", None
    if exp.mode == "exact":
        want, got = _lines(exp.text), _lines(stdout)
    else:
        want, got = _ws(exp.text), _ws(stdout)
        pat = re.compile(".*?".join(re.escape(p.strip()) for p in re.split(r"\.\.\.|…", want)), re.S)
        if pat.fullmatch(got):
            return True, "ellipsis", None
        want = " ".join(p.strip() for p in re.split(r"\.\.\.|…", want) if p.strip())
    if exp.mode == "exact" and want == got:
        return True, "exact", None
    if similarity is None:
        return False, exp.mode, None
    ratio = round(difflib.SequenceMatcher(None, want, got).ratio(), 3)
    return ratio >= similarity, "similarity", ratio


def first_difference(exp: Expectation, stdout: str) -> str:
    """A short pointer to where the output differs, for the flag."""
    if exp.mode == "regex":
        return f"no line matches /{exp.text.strip()[:80]}/"
    want = _lines(exp.text).split("\n")
    got = _lines(stdout).split("\n")
    for i, w in enumerate(want):
        if w.strip() in ("...", "…"):
            continue
        g = got[i] if i < len(got) else "(no line)"
        if exp.mode == "exact" and w != g:
            return f"line {i + 1}: expected “{w[:80]}”, got “{g[:80]}”"
    return f"expected “{_ws(exp.text)[:80]}”, got “{_ws(stdout)[:80]}”"

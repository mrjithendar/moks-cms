# Lab block markers (for authors)

The lab runs an article's marked code blocks in an empty, offline sandbox (or read-only against the cluster) and
reports what happened as fact-check flags on the draft. This page is the syntax an author or the writer uses to say
how a block should be checked (KAN-125, D-290). It applies to crew drafts and to articles pushed from Git (D-201).

Every marker is a fence attribute. Readers never see them: the lab's attributes are taken off before the article is
saved, and the site's renderer drops the lab-only blocks too.

## Which blocks run

A block runs only when its fence has `verify="sandbox"` (an empty folder, no internet) or `verify="k3s-ro"`
(read-only `kubectl`). Without a marker a block passes when it exits 0.

````md
```bash verify="sandbox"
jq --version
```
````

## Markers on a verify block

| Marker | What it does |
|---|---|
| `lab="skip"` (or `lab="ignore"`) | Not sent to the lab. Reported as skipped, never counted as verified. |
| `lab="no_run"` | A syntax check only: `bash -n` (bash, sh, shell, zsh), Python `compile` (python, py), `terraform fmt -check`, then `terraform validate` when `terraform init` needs no download (terraform, hcl, tf), JSON and YAML parse, `node --check` (js), `gofmt -e` (go). Another language is reported as not checked. A syntax check is not counted as verified. |
| `lab="should_fail"` | Passes when the block exits non-zero. |
| `exit="0,2"` | The exit codes that pass (0 to 255, comma or space separated). Wins over `should_fail`. |
| `env="KEY=value KEY2=value"` | Environment for the block. Pairs are separated by spaces, so a value has no spaces. |
| `cwd="sub/dir"` | The folder the block runs in, relative to the run's folder (made if missing). No absolute paths, no `..`. |
| `timeout="20"` | Seconds. It can only lower the lab's own limit (`SEO_LAB_JOB_TIMEOUT_SECONDS`), never raise it: a larger value is reported and the lab's limit applies. |

Several `lab` words go in one attribute: `lab="no_run should_fail"` is allowed, though rarely useful. `no_run`, `env`,
`cwd` and `timeout` apply to sandbox blocks only; on a `k3s-ro` block they are reported and ignored. A marker the lab
does not understand is reported as "Lab marker ignored" and the block runs without it.

````md
```bash verify="sandbox" exit="1" env="LOG_LEVEL=debug" timeout="10"
grep -q needle haystack.txt
```
````

## Expected output

Put the expected **stdout** in the fence right after the block (blank lines between at most), with `expect=`:

| `expect=` | Match |
|---|---|
| `exact` | Line by line, after trailing spaces and leading/trailing blank lines are removed. |
| `ellipsis` | doctest style: `...` (or `…`) stands for any text, across lines too; runs of whitespace count as one space. |
| `regex` | A Python regular expression that must match somewhere in the output (`re.search`, multiline). The regex block is hidden from readers. |

````md
```bash verify="sandbox"
terraform version
```

```output expect="ellipsis"
Terraform v...
on linux_...
```
````

Only stdout is compared: add `2>&1` to the command for a tool that prints to stderr. The expected output must still
be what the command really prints (D-202): a checked block is not an "Unrecorded output" error, but a mismatch is a
warning flag and the block is not counted as verified.

**Similarity.** The owner may set `SEO_LAB_EXPECT_SIMILARITY` (a ratio above 0 and at most 1). It has no default:
unset, only exact, ellipsis and regex matches count. When set, an `exact` or `ellipsis` expectation that does not match
still counts when the output is at least that similar (difflib ratio), with a warning that says so. Regex is never
compared by similarity.

## Hidden setup, teardown and negative control

These blocks are never shown to readers and need no `verify` attribute. They are for the sandbox only.

| Fence | When it runs |
|---|---|
| `lab="setup"` | Before every sandbox block (all setup blocks, in order). Any failing line fails the setup, and the block is reported "not verified". Its output is not part of the block's output. |
| `lab="teardown"` | After every sandbox block, whatever the block's result. Its failure is reported on stderr only. |
| `lab="check"` | The negative control. In one run: setup, the check (it must **fail**), every sandbox step in order, the check again (it must **pass**), teardown. |

The block runs as `bash -c` after the setup, so the setup must `export` what the block reads; a `cd` in the setup
carries over. A block without a session tag runs in its own run. The negative control runs every sandbox step in one
shell, in order, so exports and `cd` carry from step to step (a step with its own `env` or `cwd` runs apart); a
failing step does not stop the others.

## Blocks in a session (`# lab:session=NAME`, D-293)

Blocks that share a session (KAN-126) run in one shell, one after the other. In such a block:

- `exit`, `lab="should_fail"` and `expect=` work as above. The session still stops at its first non-zero exit, so a
  block that should fail ends its session.
- `lab="skip"` and `lab="no_run"` blocks are left out of the session run. A `no_run` block gets its syntax check alone.
- `env`, `cwd` and `timeout` are reported and ignored: export and `cd` inside the session instead.
- Hidden setup and teardown do not wrap session blocks: make the setup the session's first block.

````md
```bash lab="setup"
export APP_ENV=test
mkdir -p config
```

```bash verify="sandbox"
printf 'env: %s\n' "$APP_ENV" > config/app.yaml
```

```bash lab="check"
grep -q 'env: test' config/app.yaml
```
````

A block that runs inside the script the markers need (setup, teardown, `env`, `cwd`, `timeout`, `no_run`) gets no
terminal capture (`capture="png|gif"`).

## What the draft flags say

| Outcome | Flag |
|---|---|
| Passed (exit code as expected, output matched) | none; counted as verified |
| `lab="skip"`, or `no_run` for a language without a check | warning "Skipped in the lab" / "no syntax check"; not verified |
| `no_run` passed | warning "Syntax checked only"; not verified |
| `no_run` failed | error "Syntax check failed" |
| Exit code not the expected one | error "exited N, but the block expects …" |
| Output differs from `expect=` | warning "Output does not match its expected output"; not verified |
| Matched by similarity only | warning; counted as verified |
| Setup failed, block timeout reached, `cwd` not usable | warning "Not verified: …" |
| Negative control passes before the steps | warning: the check does not show that the steps work |
| Negative control still fails after the steps | error |
| Negative control could not run | warning |

When a draft has shell blocks and none counted as verified, the first flag is still "No command was verified in the
lab" (D-279). The Review page's transcript (KAN-127) shows the outcomes `skipped`, `syntax_checked` and
`output_mismatch` next to passed, failed, not verified and not run.

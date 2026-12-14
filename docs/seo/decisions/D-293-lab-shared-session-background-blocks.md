## D-293 Lab blocks share a shell session, capture values and run servers in the background (KAN-126, 2026-12-14)

- **Context.** Every `verify="sandbox"` block ran alone: its own lab pod, a fresh shell in a new empty folder. An
  article whose second block uses a variable the first exported, or calls a server the first started, could not be
  verified. Research items 3 and 4 of KAN-124 (Innovation Engine, Cloudflare Sandbox, Doc Detective variables, Runme
  background, Cloudflare `startProcess`).
- **Syntax.** `lab:` comment tags inside the block, the style `# lab:emulators=name` already uses (D-279). They work in
  sandbox blocks only and are removed from the published draft (`strip_session_tags`; `# lab:emulators=` stays as
  before):
  - `# lab:session=NAME`: blocks with the same NAME run in order in one lab run and share one session. Opt-in: a
    block without it runs alone, as before.
  - `# lab:export=VAR=REGEX`: after the block, REGEX (Python `re.search`, multiline) is searched in its stdout and
    stderr; group 1, or the whole match, becomes the exported variable VAR for the later blocks.
    `# lab:export=REGEX` with named groups `(?P<VAR>...)` sets each VAR. A pattern that does not match fails the block.
  - `# lab:background`: the block starts and keeps running; the session goes on to the next block.
  - `# lab:wait=TARGET`: wait until TARGET answers: a port (`8000`, `host:8000`, `tcp://host:8000`) that accepts a
    connection, or an `http(s)://` URL that answers with a status below 500 (no proxy). On a background block the
    wait comes right after it starts; on any other block, before the block runs.
- **Semantics (Innovation Engine).** Exported variables (including `PATH`) and the working folder carry over; plain
  shell variables, functions and aliases do not. Each block runs in `bash -lc` with an EXIT trap that saves `env -0`
  and `pwd`; the next block starts from them. The session stops at its first failing block; the later blocks are
  "Not verified: it did not run because block N before it in the same session failed" (a warning, outcome `skipped`
  in `seo_lab_commands_total`).
- **Limits.** No new number. The whole session, waits included, has the run's command time (`LAB_TIMEOUT_SECONDS`); a
  readiness wait ends when that time is used up, or when the background block exits first. The wait polls every
  second, the tool cache wait's interval (D-276). The joined command is one lab request, so a session's blocks
  together must fit the request's existing 2,000 characters; a longer session is refused like any long command.
- **Clean-up.** At the end of the session every background block gets SIGTERM to its process group, one poll to exit,
  then SIGKILL, and is reaped; anything a foreground block left running (`&`) is killed with its group. Each
  background block's stdout and stderr are kept in its result.
- **How it runs.** `app/execution/lab_session.py` (stdlib only, copied into the lab image). The flow (`lab_verify`,
  `_session_result`) joins a session's runnable blocks with `# lab:block=N` lines and sends one lab run (captures:
  `gif` if any block asked for one, else `png`; the picture is the session transcript and goes after the last block
  that asked). The runner (`lab_runner.run_sandbox`) splits them, runs `Session`, and returns `blocks`: one result per
  block (exit code, output, seconds, background, ready, exported names, skipped). The manager checks and redacts them
  again (`session_results`); `split_session` gives each block its own result, so flags, evidence (D-202) and the
  transcript (D-286) stay per block. Installs and fallbacks are counted once per session. A lab image without this
  file would run the joined command as one script (the `# lab:block` lines are comments).
- **Logs and traces (D-274).** Plain-English lines `lab_session_started`, `lab_block_started`, `lab_block_finished`,
  `lab_block_skipped`, `lab_background_started`, `lab_ready_wait`, `lab_session_export` (names only, never values),
  `lab_background_stopped`, `lab_session_finished`; steps `lab.block`, `lab.background`, `lab.ready_wait`,
  `lab.background_stop` become child spans of the run's attempt.
- **Writer note.** `lab_tag_note` explains the four tags in one passage.
- **Not changed.** Blocks without a session tag; k3s-ro blocks; the per-block fence attributes of KAN-125. A Git
  article's own body is shown by the site as written, so its `lab:` comments show there, as `# lab:emulators=` does.

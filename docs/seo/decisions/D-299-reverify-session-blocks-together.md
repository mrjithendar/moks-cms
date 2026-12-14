## D-299 Weekly re-verification runs a post's session blocks together, as the draft lab did (2026-12-14)

- **Context.** `reverify_published_flow` (D-291, KAN-131) ran each recorded passing `verify` command on its own. Since
  KAN-126 (D-293) blocks tagged `# lab:session=NAME` share one shell (exports, the working folder, background
  processes, `# lab:export=`, `# lab:wait=`), and since KAN-125 (D-290) a block's markers (`lab="should_fail"`, `exit`,
  `env`, `cwd`, `timeout`, expected output, hidden setup and teardown) decide whether it passed. A re-verified block
  that needs an earlier block of its session was reported broken, and a `should_fail` block was never re-checked.
  The published article cannot rebuild any of this: readers get neither the lab attributes nor the session tags.
  Jira KAN-138.
- **Decision.**
  - Each `verify` recording the draft lab makes now carries its block's recipe (`lab` on the evidence entry,
    `recording_recipe` in `seo-agent/app/flows/lab_verify.py`): the block's place among the draft's marked blocks, its
    session name, its fence's lab attributes (without `capture`), the expected output after it, the draft's hidden
    setup and teardown, and the block's outcome in the draft (`passed`, `failed`, `output_mismatch`, ...). Crew drafts
    and Git imports both record it (both go through `_verify_in_lab`).
  - The web app (`reverifyCommands`, `src/lib/editorial/reverify.ts`) hands out, for such recordings, each block that
    passed and every earlier block of its session (the shell it needs), once per block, in block order, while the
    block's first line (session tags left out) is still in the post; the recipe goes to the flow as it is.
  - The flow rebuilds an article body from the recipes (`body_from_recordings`) and runs it through the draft lab's own
    `_verify_in_lab`: no second copy of the session, marker, setup/teardown or expected-output logic. Each block is
    reported on its own from the lab transcript (KAN-127), with its block and session: `failed` is `broken`;
    `passed` is `passed`; `output_mismatch` (ran as its markers want, printed something else, a warning in a draft) is
    `passed` with the difference in the reason; anything the lab did not judge is `unchecked`.
  - Recordings made before this change have no recipe: their commands run one at a time as before (exit 0, once per
    mode and command), the run log says so, and when one of them carries a session tag the report's note says such a
    command may show as broken. A new draft or Git import of the post records them in full.
- **Not changed.** No new limit or timeout; the draft lab's `SEO_LAB_MAX_COMMANDS` still applies to the rebuilt body.
  No migration: the recipe lives in the draft document's `lab_evidence`, and the results' `block` and `session` in
  `seo_post_reverify.results` (jsonb). The negative control (`lab="check"`) is not part of a re-verification.

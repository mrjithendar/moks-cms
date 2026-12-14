## D-299 Golden output per re-verified command: the latest good output, compared on re-verify (2026-12-14, KAN-134)

- **Context.** Epic KAN-124: the weekly re-verification (D-291, KAN-131) only asked whether a command still exits 0. A
  command can keep working and print something else (a new column, a renamed field, a changed version string), and the
  article's output block is then wrong. Owner decision, 2026-12-14 (KAN-134): keep only the latest good output of each
  block, one stored output per block (no history); a difference on re-verify is a **warning**, not a break; the stored
  output is replaced when the editor accepts the change, and a new passing lab run replaces it too.
- **The golden output** of a command (`lib/editorial/reverify.ts` `reverifyCommands`): the stdout of its latest
  passing `verify` recording in `seo_drafts.document.lab_evidence` (D-202), or the output an editor accepted after
  that recording, whichever is newer. A recording whose output missed its expected output (KAN-125, D-290) is not a
  good output: lab_verify now marks it `output_mismatch: true` and it is never the golden one. Accepted outputs live in
  `seo_post_reverify.golden` (migration 0096), one per command (`mode\ncommand`: output, when, who); a newer passing
  lab recording wins over them, so nothing older is ever kept.
- **Comparison** (`seo-agent/app/flows/reverify.py` `drift`): `/editorial/reverify/next` hands each command out with
  `expected`. A run that passed is compared with KAN-125's `compare` in `exact` mode (trailing spaces and blank edge
  lines ignored); by similarity only when the owner set `SEO_LAB_EXPECT_SIMILARITY` (still no default). No golden
  output: no comparison. A broken or unchecked command is never compared.
- **Drift.** A passed command that differs is reported with `drift`, `driftReason` (the first difference, as KAN-125's
  flags say it) and the new `output` (at most the lab's 12 000 characters). The verdict stays `passed`; the row counts
  `drift`. The Calendar's Needs attention gets a warning row ("N live posts have commands that still work but printed
  something else…"), and the editor's Lab re-verification panel lists each such command with the new output and
  **Accept new output** (`POST /api/admin/posts/{id}/reverify/accept`, admins, audited `post.reverify_accept`), which
  stores that output as the golden one and clears the warning. Not while a check of the post is running.
- **Logs.** `reverify_command` says "still works, but prints something else than its last good output: …";
  `reverify_finished` counts the drifted commands. Both at warning level.
- **Not in this change.** No history of outputs (owner). Commands with hidden setup or markers still re-run as their
  plain text (D-291), so their output can differ from the scripted run's; that shows as drift, which an editor accepts.

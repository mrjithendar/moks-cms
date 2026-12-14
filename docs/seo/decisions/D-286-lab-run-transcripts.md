## D-286 Lab run transcripts on the Review page (KAN-127, 2026-12-14)

- **Context.** A failed lab block left the editor a flag with 300 characters of stderr; the rest (the full command,
  stdout, exit code, time taken) was only in Jaeger and Loki. Research item 14 (KAN-124), after Doc Detective's
  `record`.
- **Recording.** `lab_verify` (`_verify_in_lab`) keeps one entry per marked block, `block_transcript`: `block`, `mode`,
  `command` (as run, fence attributes removed), `outcome` (`passed`, `failed`, `not_verified`, `not_run`),
  `exit_code`, `stdout`, `stderr`, `seconds` (the pod's `timing.command_s`, else the whole run as the flow saw it),
  `total_s`, `timed_out`, and `notes` (the reasons of the block's own flags). A block the lab would not run (Can't
  verify, refused) or never reached (the lab went away) is `not_run`, with its reason.
- **Limits.** The output is the lab manager's, already redacted and capped (stdout 12,000, stderr 4,000 characters:
  now `STDOUT_MAX` / `STDERR_MAX` in `execution/evidence.py`, the same numbers). No new size.
- **Storage.** With the run result on the draft: a crew draft's document gets `lab_transcript` (saved with the
  document, like `lab_evidence`); a Git article's lab report sends `transcript`, stored under `document.lab.transcript`
  (D-201) after the web app checks and caps each entry (`src/lib/editorial/lab-transcript.ts`). No migration.
- **Flags keep their shape.** `fact_check_flags` are unchanged (claim, reason, severity). The web app links a flag to
  its block by its message: it starts with the block's command and ends with one of the block's notes
  (`labBlockForFlag`).
- **Display.** The Review page (`/admin/review/{draftId}`, crew drafts and Git articles) shows Lab run transcript: one
  closed row per block (failed rows open) with the outcome, exit code, time and mode; expanded, the notes, the command,
  stdout and stderr. Each lab flag under Needs a human check has a Transcript (block N) link to its row; the post
  editor's AI draft notes link there too (Lab transcript).
- **Untrusted text.** Command output is rendered only as React text children in `<pre>`, never as HTML.
- **Not changed.** Markers and assertions (KAN-125) and shared sessions (KAN-126) are separate; the lab run itself,
  its limits and its flags' wording are as before.

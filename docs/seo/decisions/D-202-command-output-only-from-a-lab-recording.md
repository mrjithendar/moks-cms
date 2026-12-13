## D-202 Command output in a written draft only from a lab recording (2026-12-13, KAN-47)

- **Problem.** The "CI/CD Tools for Kubernetes" draft (calendar 4a24869e, 2026-12-07) showed
  `kubectl -n runners get autoscalingrunnerset` output the Content Writer wrote from memory (wrong scale set name,
  invented columns). The lab could not have recorded it (the lab's role could not read ARC objects until site PR #75),
  nothing tied an output block to a recording, and only the fact-check model caught it, at the end of the pipeline.
- **Decision.**
  - **Evidence.** Every lab run of draft_topic_flow is a recording (`app/execution/evidence.py`): id `ev_…`, mode,
    command, exit code, redacted stdout/stderr, `captured_at`, flow run. The writer makes them with a new tool,
    `capture_output` (read-only kubectl → `k3s-ro`, anything else → the empty sandbox; the same command twice is
    recorded once); every `verify="…"` block lab_verify runs is one too. They are kept across attempts in the run's
    state and saved with the draft as `document.lab_evidence`. No migration: the draft document holds them.
  - **Writer contract.** The writer, the editorial-writing skill (1.1.0) and the lab note say: output only as the lab
    recorded it, copied into ```` ```output evidence="ev_…" ````; lines may be left out (`...`), never added or
    changed; output quoted from one of the draft's sources names it (`source="https://…"`); without a recording, the
    command and the expected result in prose. fact-checking (1.1.0): an output block with neither is an error.
  - **Deterministic check.** After the lab step, `output_provenance` reads every output block (language
    output/console/shell-session/terminal, a shell block with a `$ ` prompt followed by output, a plain/text block right
    after a shell block, or any fence naming evidence): no recording → error "Unrecorded output"; a line the recording
    does not have, in its order → error "Output differs from its recording". These are fact-check flags like a failed
    lab command, so the item stops at Validation failed and Mark fixed (D-198) clears them. A block found verbatim in
    the person's current post (Improve/Regenerate) is theirs and is not checked. Articles pushed from Git are the
    author's and are not checked.
  - **Lab.** `validate_k3s_ro_command` accepts the namespace before the verb (`kubectl -n runners get …`, how articles
    write it); every token is still checked against the forbidden flags and resources.
- **Not in this change (KAN-47 follow-ups).** The editor's flag actions (Insert recorded output, Remove block, Record
  now), the web app's own `output_provenance` quality check row, and the optional stale-recording age (an owner's
  number, empty = not checked).

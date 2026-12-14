## Weekly re-verification runs session blocks together (D-301, KAN-138, 2026-12-14)

- seo-agent `app/flows/lab_verify.py`: `recording_recipe` (the `lab` recipe on each `verify` recording, with the
  block's outcome after the transcript), `body_from_recordings`; the lab run's purpose names a live post.
- seo-agent `app/flows/reverify.py`: recordings with a recipe run through `_verify_in_lab` (`_as_drafted`), older ones
  one at a time (`_one_by_one`, the previous loop) with a run-log line; `from_transcript`, `has_recipe`; results carry
  `block` and `session`.
- Web `src/lib/editorial/reverify.ts`: `reverifyCommands` hands out recipe blocks (passing blocks and the earlier
  blocks of their session), `shownLine`; report schema takes `block` and `session`. `ReverifyPanel.tsx` shows the
  line readers see and the block/session. User guide: Editorial automation.
- Tests: `seo-agent/tests/test_reverify_sessions.py` (new; real local lab runner), `tests/editorial-reverify.test.ts`.
- Open: posts whose recordings predate D-301 keep per-command checks until a new draft or Git import records them.

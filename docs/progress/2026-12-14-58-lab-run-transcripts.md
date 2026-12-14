## Lab run transcripts (D-286, KAN-127, 2026-12-14)

- `seo-agent/app/flows/lab_verify.py`: `block_transcript`, one entry per marked block (command, stdout, stderr, exit
  code, seconds, outcome, notes) in `doc["lab_transcript"]`.
- `seo-agent/app/execution/evidence.py`: `STDOUT_MAX` / `STDERR_MAX` name the existing caps.
- `seo-agent/app/flows/draft_images.py`: the Git lab report sends the transcript.
- `src/lib/editorial/lab-transcript.ts`: read, check and cap entries; link a flag to its block.
- `src/lib/editorial/git-import.ts`: the report's `transcript` is stored in `document.lab.transcript`.
- `src/components/seo/LabTranscript.tsx`, `NewArticleReview.tsx`, `DiffReview.tsx`, review page: Lab run transcript
  section and Transcript links on lab flags.
- `src/lib/seo-intel/handoff.ts`, `src/app/admin/posts/[id]/CrewNotes.tsx`: AI draft notes link to the transcript.
- `src/lib/user-guide.ts`: how to read the transcript.
- Tests: `seo-agent/tests/test_lab_transcript.py`, `seo-agent/tests/test_research_drafting.py`,
  `tests/lab-transcript.test.ts`, `tests/editorial-git-import.test.ts`.
- Commands: related seo-agent tests (uv) and web tests (Node 26) pass; typecheck and eslint on the changed files pass.
  Full suites left to CI.

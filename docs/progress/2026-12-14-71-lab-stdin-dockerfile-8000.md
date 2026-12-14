## Lab: Dockerfile from stdin, 8,000-character commands (D-300, 2026-12-14)

- `seo-agent/app/execution/lab_build.py`: `-f-` / `-f -` / `--file=-` / `docker build -`; attached short options.
- `LAB_COMMAND_MAX = 8000`: `app/execution/evidence.py`, used in `app/main.py`, `app/flows/lab_verify.py`,
  `app/flows/reverify.py`; web `src/lib/editorial/lab-transcript.ts`, used in `output-blocks.ts`, `reverify.ts`.
- Tests: `seo-agent/tests/test_lab_build.py` (two new). After release: regenerate the BuildKit draft (a3ca1c5b).

## Lab: fact-check flags say what really ran (D-230, KAN-95, 2026-12-14)

- `seo-agent/app/execution/lab_limits.py` (new): `needs_outside`, `named_versions`, `version_differs`.
- `seo-agent/app/flows/lab_verify.py`: can't-verify warnings before a run, emulator and version warnings, proposed
  tool additions, writer note, run log.
- `src/lib/user-guide.ts`: lab check warnings.
- Tests: `seo-agent/tests/test_lab_flags.py`; `seo-agent` lab tests and `tests/user-guide.test.ts` pass locally.

## Lab: command time starts when the pod starts (D-226, KAN-92, 2026-12-13)

- `seo-agent/app/execution/lab.py`: `LabManager._wait_started` (reads the Job's pod), `not_started` answer; Job deadline includes the start time; `build_lab_job(runner_timeout_s=)`.
- `seo-agent/app/config.py`, `main.py`: `SEO_LAB_START_TIMEOUT_SECONDS` (0 = same as the job timeout).
- `seo-agent/app/flows/lab_verify.py`: "did not start in time" warning; the call to the lab waits for start + command time.
- Tests: `seo-agent/tests/test_drafting_and_lab.py`.

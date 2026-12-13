## Command output only from lab recordings (D-202, KAN-47, 2026-12-13)

**What changed.** The Content Writer gets a `capture_output` tool that runs one command in the lab (read-only kubectl
or the sandbox) and returns a recording id with the real output. draft_topic_flow keeps every recording (the tool's
and the marked commands') in the draft document as `lab_evidence`, and after the lab step checks every output block:
one that names no recording, or shows a line its recording lacks, is a fact-check error, so the item stops at
Validation failed before the fact-check model reads it. The writer's instructions, the lab note and the
editorial-writing and fact-checking skills (both 1.1.0) say so. The lab's k3s-ro mode accepts `kubectl -n <ns> <verb>`.

**Files.** seo-agent: `app/execution/evidence.py` (new), `app/tools/__init__.py` (capture_output), `app/flows/lab_verify.py`
(recordings, lab capture), `app/flows/draft_topic.py` (writer context, check), `app/state.py`, `app/agents/catalogue.py`
(writer tool, rules, agents-v4), `app/execution/lab.py` (namespace before the verb), skills + `skills.lock.json`;
tests `tests/test_output_provenance.py` (new), test_tools_api, test_agent_admin, test_skill_registry (versions).
Web: `src/lib/user-guide.ts`. Docs: D-202.

**Commands.** seo-agent `ruff check app tests` clean, `mypy app` clean; `pytest` (with SEO_AGENT_TEST_DATABASE_URL):
1216 passed, 7 failed (the LightGBM ML tests that need libomp, which this Mac lacks; not related). Web: see the PR.

**Open.** Editor flag actions (Insert recorded / Remove / Record now), the web quality-check row and the stale-recording
age (KAN-47 follow-ups). Needs the crews and lab images released and rolled out to take effect.

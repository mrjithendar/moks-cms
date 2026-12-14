## Quality Reviewer: long-output cap (D-253, 2026-12-14)

- `seo-agent/app/agents/catalogue.py`: `quality_reviewer` uses `long_output=True` instead of `max_tokens=8192`.
- Tests: `test_agents.py::test_quality_reviewer_gets_the_long_output_cap`.
- Manual steps: none. After the release, push the article again (or re-run its checks) so the review runs with the
  new cap.

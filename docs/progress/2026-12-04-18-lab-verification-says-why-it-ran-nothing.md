## Lab verification says why it ran nothing (2026-12-04)

- **Why.** The owner asked why new_article_flow #20 (Terraform, calendar 2b603ff7) did not use the sandbox. The run
  only showed `verify_and_capture succeeded: enabled yes, blocks 0, verified 0`. The lab was on. The writer had the
  tagging instruction and marked nothing, which was correct: the only shell block was `terraform init/plan/apply`, and
  the lab image has no terraform and no internet access. Finding that out meant reading the writer's prompt and
  response in the database.
- **Also found (no code change here).** The SEO agent ran build fdac0961 (#283) from 12-03 11:26Z, without #287, #288
  or #290: every deploy since then said `restart: website`. Flow run pods run the agent's build, so #18 and #19 still
  got 401 from the lab after #287. Fixed on the cluster by a `restart: crews` deploy (agent on d9745a15 since 08:19Z),
  and in the deploy itself by jithendar.com #58: it also restarts whatever runs an older image than the registry has.
- **What changed.** `verify_and_capture` logs in words when nothing runs: the lab is off; the writer marked no command
  (with how many shell blocks the draft has, and what the lab can run); or the lab is on without
  `SEO_LAB_MANAGER_URL` (a warning; it was silent). The step detail gains `shell_blocks`.
- **Files.** `seo-agent/app/flows/new_article.py`, `seo-agent/tests/test_drafting_and_lab.py`.
- **Commands (local).** `pytest tests/test_drafting_and_lab.py`: 43 passed (3 new). Full seo-agent suite: 879 passed,
  22 skipped, 7 failed: the LightGBM tests that need `libomp`, which fail locally on master too. `ruff check`: clean.

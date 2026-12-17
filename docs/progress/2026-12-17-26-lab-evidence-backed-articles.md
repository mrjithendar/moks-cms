## Articles drafted from Lab experiment evidence (D-434, KAN-217, Phase 38, 2026-12-17)

- `src/lib/lab-experiments/article/evidence.ts` (new): evidence view of a linked experiment, its digest, the draft
  reference, the save check and the publication hold.
- `src/lib/seo-agent/callbacks.ts`: the calendar brief carries the evidence; `validateNewArticle` refuses a draft
  whose evidence changed.
- `src/lib/editorial/eligibility.ts`: `lab` gate, `lab_evidence` hold, approval always required for Lab-backed
  articles. `src/lib/metrics.ts`: `lab_evidence` refusal reason.
- `seo-agent/app/flows/experiment_evidence.py` (new) and `draft_topic.py`: experiment facts first, the moks-lab pull
  request as source, required sections, checks for fabricated figures, projections, comparisons and simulated runs.
- Tests: `tests/lab-article-evidence.test.ts`, `seo-agent/tests/test_experiment_evidence.py`.
- Not deployed. No migration. `LAB_EVIDENCE_DRAFTS=on` switches it on (off by default, the rollback). The
  owner-approved AWS trial needed before production sign-off has not been run.

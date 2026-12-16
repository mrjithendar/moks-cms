## A rewording with the same figures is no longer a contradiction (D-380 follow-up, KAN-175 D11, 2026-12-16)

- Found by the KAN-181 readiness refresh (defect D11): "Rotating every 90 days, with renewal at 60 days, leaves 30
  days" against "a 90-day lifetime ... a 30-day window" or "renewal on day 60" was judged contradicted and blocked the
  draft. It only over-blocked; nothing wrong was let through.
- Root causes: a figure written with a hyphen ("90-day", "512-MiB") was not read as a quantity, and the context of
  a figure is read from the words around it, so in "a 90-day certificate with renewal at 60 days" the 90 days takes
  "renewal" as its subject.
- Fix, the same in `quantities.ts` and `quantities.py`: the shared quantity pattern reads "90-day"; `restated` marks a
  conflict found by `matchQuantities`/`match_quantities` as the same figures in another arrangement or form when the
  evidence also states the claim's figure (as a quantity, or in a form like "day 60") and the claim states the
  evidence's other value. Such a conflict is not a contradiction: the web check gives *Requires human review*
  (`quantity_context`, blocking for a crew draft), the research check gives `partial`, and two sources that say it are
  no source conflict. Another value is still a contradiction ("a 20-day window", "renewal at 45 days").
- Regression cases contradiction-23 to 26 (23, 24 and 26 failed before the fix), unit tests in
  `tests/quality-claims.test.ts`, `seo-agent/tests/test_quantities.py` and `test_source_conflicts.py`. Every existing
  case keeps its verdict.
- No migration, no setting, no model call. Rollback: revert.

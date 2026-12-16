## Content ROI in Results (D-399, KAN-173, 2026-12-16)

- **What changed.** Results (the Calendar's Performance summary panel) combines each published calendar article's AI
  cost with its Search Console clicks (first 28 and 90 days), GA4 key events and the site analysis's content-decay
  finding: a Return column per article (cost, cost per organic click, key events, decay), an expandable Content ROI
  section with cohorts by source, category and month published, an "Export cohorts CSV" button, and ROI columns at the
  end of the per-article CSV. Cost per click is computed only when clicks > 0; otherwise "no clicks yet", "not measured
  yet" or "no AI cost recorded". Without GA4, conversions read "GA4 not connected".
- **Files.** `src/lib/editorial/roi.ts` (new), `src/lib/editorial/feedback.ts` (`ResultsView.roi`),
  `src/components/editorial/workspace/ResultsSection.tsx`, `src/app/api/admin/editorial/results/export/route.ts`,
  `src/lib/user-guide.ts`, `tests/editorial-roi.test.ts` (new), `docs/seo/COSTS.md`, D-399,
  `docs/engineering/enterprise-hardening-progress.md`.
- **Commands.** See the pull request and KAN-173 for the run results.
- **Open.** Production check: open Calendar → Performance summary → Content ROI after release (admin sign-in), or the
  cohorts CSV. MCP `get_overview` does not carry Results.
- **Rollback.** Revert the pull request. No migration.

## Live Lab page and Lab monitoring (D-409, KAN-197, Phase 24, 2026-12-16)

- Settings → AI & SEO → Lab gains four expandable sections above the settings, no tabs: Worker and target (ready,
  cordoned, not joined or unknown; label and taint; capacity), Queue (runs in flight and each Lab Job with a plain
  waiting reason), Signed evidence (week counts, refusal reasons, latest rows) and Monitoring (the alerts).
  `src/app/admin/settings/sections/lab-status.tsx`, `src/lib/lab/status.ts` (new), `lab.tsx` (one hook); user guide
  updated.
- `GET /internal/lab/status` (agent token only) from `seo-agent/app/execution/lab_status.py` (new): no node
  addresses, Job specs, environment, credentials or desktop details; the web app also drops credential-like fields.
  Desktop access is only a link to an https gateway (`LAB_DESKTOP_URL`) without credentials; nothing is stored.
- New metrics `seo_lab_target_ready`, `seo_lab_runs_in_flight`, `seo_lab_evidence_total`, `moks_lab_evidence_total`.
  Alert rules are proposed for `k8s-deployments` (not edited from here).
- Tests: `seo-agent/tests/test_lab_status.py` (8), `tests/lab-status.test.tsx` (7: layout classes for phone and
  desktop, read-only, no tabs, permissions, credential redaction), `tests/lab-settings.test.tsx` (5). The layout was
  checked from the rendered markup, not in a browser.
- Manual steps: RBAC for the seo-agent to `get`/`list` nodes; the PrometheusRule in `k8s-deployments`;
  `LAB_DESKTOP_URL` if wanted. Admin actions (pause, resume, cancel) are not built, so there is nothing to audit yet.

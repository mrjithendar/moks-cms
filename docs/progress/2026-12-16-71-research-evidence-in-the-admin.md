## Research evidence in the admin, Phase 07 (D-357, 2026-12-16)

- The Editorial Calendar row's Research part now shows the latest research brief and, per claim, whether the text the
  researcher retrieved supports it, with the excerpt, source tier, version and retrieval time.
- New read-only endpoint for paging and filtering the claims: `GET /api/admin/editorial/calendar/{id}/research/evidence`.
- Tests: `tests/research-evidence-view.test.tsx` (pure view, admin-only route with paging and filters, the open row's
  loader, server-rendered component with Kubernetes, AWS, Terraform and Python sources).
- No migration; nothing is written.

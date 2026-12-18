## Desktop evidence to the exact draft revision (KAN-252, 2026-12-18)

- New: `lab:evidence-submit` API key scope, `GET /api/v1/lab/evidence/drafts/{id}`, `POST /api/v1/lab/evidence`,
  `src/lib/lab/desktop-evidence.ts` and "Lab desktop evidence" on the draft's review page. D-452.
- Tests: `tests/kan252-desktop-evidence.test.ts` (wrong draft and revision, closed draft, replay, malformed and
  unchecked media, whole-desktop screenshots, credentials, the MOKS-Labs watermark, stale and tampered runs, the
  switch off) and `tests/kan252-desktop-evidence-api.test.ts` (key scope, routes, status codes).
- Not done here: the desktop's submit script (k8s-deployments PR for the owner's review) and the dry run in an
  authorized environment.

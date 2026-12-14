## Lab settings screen, read-only (D-265, KAN-108, 2026-12-14)

- New Settings → AI & SEO → Lab (`/admin/settings/ai-seo?section=lab`): the lab's tools, Python sets, npm tools, tool
  cache contents and mirrors, the shared pool and sidecar emulators with their demand, and the limits in effect with
  where each is set. Read-only.
- seo-agent: `GET /internal/lab/settings` (`app/lab_settings.py`); the tool cache's `/manifest` adds `mirrors` and
  `skipped`; the image copies `lab/npm/`.
- jithendar.com #94 lets the agent read the cache's `/manifest` (port 8080 only).
- Tests: `seo-agent/tests/test_lab_settings.py`, `tests/lab-settings.test.tsx`, plus the settings and user-guide suites.

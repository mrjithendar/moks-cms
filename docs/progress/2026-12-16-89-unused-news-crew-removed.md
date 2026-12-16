## Unused News Desk crew removed (2026-12-16)

D-365. No migration. Phase 01 gap analysis row 27 (G-DUP-5, G-DUP-6).

- seo-agent: removed `app/news/crew.py`, `tools.py`, `quality.py`, `images.py`, the drafting and cover code in
  `app/news/desk.py`, the crew's schemas, its registry, category, test-run, tool-allowlist and skill-tag entries, and
  four unused web app client methods. `news` is a retired crew like `editorial` (D-197).
- Web app: removed four callback routes only the crew used, the six news default skills and their run tags. A default
  the site no longer ships shows as "Retired default" on the Skills page and can be deleted.
- Tests: `tests/news-desk.test.ts`, `tests/agent-skills.test.ts`, `tests/crewai-config-bundle.test.ts`, seo-agent
  skills, catalogue, console, schema and news flow tests.
- Rollback: revert.

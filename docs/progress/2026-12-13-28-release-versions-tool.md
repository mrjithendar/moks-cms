## The researcher checks version numbers in the official registries (D-214, KAN-48, 2026-12-13)

- `src/lib/editorial/release-versions.ts`: `releaseVersionsCallback` for Terraform providers, HashiCorp products, PyPI
  and npm; `sortVersions`; route `POST /editorial/research/release-versions` in `src/lib/seo-agent/internal-server.ts`.
- `seo-agent/app/tools/__init__.py`: `release_versions` tool (allowlisted; one lookup per run, transient failures
  retried once, `source_url` reported as read); `app/webapp.py` client method.
- `seo-agent/app/agents/catalogue.py`: the Editorial Researcher holds `release_versions` (agents-v4);
  `app/flows/gap_research.py`: the gap check's notes name it.
- Tests: `tests/editorial-release-versions.test.ts`, `seo-agent/tests/test_release_versions.py`.
- Checked live on 2026-12-13 against the four registries: hashicorp/aws 6.69.1 (2026-10-15), Terraform 1.16.6
  (2026-10-14), PyPI crewai latest 1.15.52, npm next 15.1.0 all answered.
- Docs: `docs/seo/decisions/D-214-release-versions-from-official-registries.md`, `docs/seo/CREWS.md` (tools table).
- After release: refresh `crewconfig/tools/tools.yaml` in jithendar.com (the new tool), then regenerate the Terraform
  draft (KAN-55).

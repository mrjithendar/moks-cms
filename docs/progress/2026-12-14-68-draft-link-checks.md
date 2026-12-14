## Draft link checks with HEAD requests from seo-agent (D-296, KAN-133, 2026-12-14)

- seo-agent: `app/execution/links.py` (new) collects a draft's URLs and leaves out examples, reserved names and private
  addresses; `LabVerification._check_links` (`app/flows/lab_verify.py`) runs in `draft_topic_flow`'s verify step and
  in the Git article lab step of `add_images_to_draft_flow`; `HttpWebApp.check_links` (`app/webapp.py`).
- Web app: `POST /internal/seo-agent/editorial/link-check` (`draftLinkCheck`, `callbacks.ts`); `checkDraftLinks` in
  `broken-links.ts`; `linkFetcher` and the `HEAD` / `GET_HEADERS` methods in `crawler.ts`; setting
  `links.check.draftConcurrency` (default 1).
- Editor: link-check warnings get Mark fixed (`CrewNotes.tsx`, `draft-flags.ts` `isResolvable`, `note-kind.ts`).
- Docs: `docs/seo/INTERNAL_LINKING.md` "Draft link check".
- Tests: `seo-agent/tests/test_link_checks.py` (new), `test_contract.py`, `conftest.py`; `tests/seo-link-tools.test.ts`.
  Ran pytest on test_link_checks, test_contract, test_drafting_and_lab, test_lab_flags, test_research_drafting,
  test_output_provenance, test_lab_logs, test_media_flow, test_flows, test_workflows; ruff; mypy; vitest on
  seo-link-tools and editorial-draft-flags; tsc; eslint on the changed files.

## Research, drafting and images: three flows (D-179, 2026-12-06)

- **Why.** Owner brief "Phase 6: research, article drafting and image generation". Owner answers: a switch with
  rollback (off by default; `new_article_flow` stays for Improve and rollback until Phase 10); research at drafting
  time.
- **What changed.**
  - seo-agent: `app/flows/content_research.py` (load → gather → Editorial Researcher → store),
    `app/flows/draft_topic.py` (load → Content Writer → check → web validation → save; one retry),
    `app/flows/draft_images.py` (plan → follow → finish), `app/flows/lab_verify.py` (new_article_flow's lab step,
    shared), `app/flows/schedule_topic.py` (logs drafting), `app/agents/schemas.py` (research sources with publisher,
    date, reliability and kind; findings, conflicts, outline, internal links; the writer's SEO fields and source
    references), `app/agents/catalogue.py` (post-processing keeps only sources and paths the agent had;
    `agents-v2` prompts), `app/state.py`, `app/webapp.py` (six callbacks), `app/workflows/catalogue.py` (two event
    triggers), `app/flows/__init__.py`, `app/metrics.py`, `app/runs.py`.
  - Web: `src/lib/editorial/research-briefs.ts` (save, attribute, minimum, latest, search over stored data),
    `src/lib/editorial/draft-images.ts` (plan, request, settle, retry, metadata, alt checks),
    `src/lib/editorial/research.ts` (`researchFlows` switch), `src/lib/editorial/topic-flows.ts` (drafting after
    scheduling), `src/lib/seo-agent/orchestrate.ts` (`draftingFlow`),
    `src/lib/seo-intel/handoff.ts` (a research draft's fields; no cover job), `src/lib/editorial/pipeline.ts`
    (`checkDraftImages`, pause-aware), `src/lib/seo-agent/callbacks.ts` (`researchId`), internal-server routes, admin
    routes (`calendar/{id}/research`, `calendar/{id}/images`, Retry images on both paths), the Research checks card,
    the flow catalogue.
  - Migration `0076_editorial_research_drafting.sql` (+ rollback): `seo_editorial_research`, `seo_draft_images`,
    `seo_drafts.research_id`.
  - Docs: DECISIONS D-179, `docs/seo/FLOWS.md`, `docs/seo/EDITORIAL_AUTOMATION.md`, settings and user guide rows.
- **Tests.** `seo-agent/tests/test_research_drafting.py` and `tests/editorial-research-drafting.test.ts`; each file's
  header lists what is mocked (model calls, the web app or the agent over HTTP, LiteLLM, image jobs' completion) and
  what runs for real (CrewAI structured output, Postgres with the migrations, the flow runner and workflow triggers).
- **Owner's note (content.txt) checked.** Drafting starts when schedule_topic finishes (with Research first on);
  the item is `drafting`; draft_topic_flow runs the lab check, and a failed command keeps the item at
  `validation_failed` (never scheduled) until fixed; images add the featured image and technical diagrams.
- **Open issues.** Technical diagrams are the site's infographics (editable spec), not draw.io: there is no draw.io
  generator or renderer yet. `new_article_flow` still serves Improve and regenerate, and stays the rollback path,
  until Phase 10. The research brief has no admin page of its own yet (JSON routes only).

## Settings in eleven categories; Integrations is the one home of every connection (2026-12-04, D-154)

- **What changed.**
  - Settings has the owner's eleven categories: General & appearance, Content & publishing, Editorial calendar,
    Integrations, AI & SEO, Users & access, Email & notifications, Media & storage, Payments & bookings, Python practice,
    System & operations. Headings per category (`SETTINGS_SUBGROUPS`); old category addresses redirect.
  - Every credential form is a section of Integrations (sign-in apps, Turnstile, email delivery, R2/S3, Cloudflare,
    Stream/Mux/Bunny, Razorpay, Cal.com, X API, LiteLLM, MOKS RAG, embeddings, SEO agent, GitHub repository). A test
    fails if a secret field or a password input appears anywhere else.
  - Integrations → All integrations: a directory of 32 integrations (27 usable, 5 listed as Not available) with
    states from the existing checks, last success, last check, webhook, used-by, credential location, access, docs,
    Configure/Set up and Test connection (new `POST /api/admin/integrations/test`; the D-149 route stays).
    Each integration's section starts with its card; each category that uses integrations starts with "Connections
    used here" (replaces Editorial calendar's Service status panel).
  - Splits with the same storage: runtime groups `cloudflare`/`cloudflare-purge`, `video-destinations`/
    `cloudflare-stream`/`mux`/`bunny-stream`, `rag-connection`/`rag`; SEO tabs Data sources → Google properties
    (`search-console`, now editable without the agent), DataForSEO, X topic spikes, Data sync; Content & links → Topics
    & keywords, Internal links & submission; the agent's embeddings card → Integrations.
  - New read-only sections: Content types & defaults, Comments & moderation, Titles & meta templates, History,
    Sign-in & registration, Sender & notifications.
  - Fixed: Hybrid RAG's test search lost its query; messages and the guide named old places (updated throughout,
    agent log messages included).
  - Migration mapping of every section: docs/SETTINGS.md section 4.
- **Files.**
  - Registry and stores: `src/lib/settings-areas.ts`, `src/lib/runtime-settings.ts`,
    `src/lib/seo-intel/settings-meta.ts`.
  - Integrations: `src/lib/integration-catalogue.ts`, `src/lib/integration-health.ts`, `src/lib/editorial/integrations.ts`
    (shared test store), `src/app/api/admin/integrations/test/route.ts`, `src/components/admin/IntegrationDirectory.tsx`,
    `src/app/admin/settings/sections/integration-directory.tsx`.
  - Sections: `src/app/admin/settings/sections/{index.ts,overviews.tsx,search-console.tsx,dataforseo.tsx,rag.tsx}`,
    `src/app/admin/(growth)/automation/sections/{index.ts,seo-x-topic-spikes.tsx,seo-topics.tsx,embeddings.tsx,
    seo-data.tsx,ml.tsx}`, `src/components/seo/merged/SeoIntegrations.tsx` (split in three),
    `src/app/admin/settings/[category]/page.tsx`; `src/components/editorial/EditorialIntegrations.tsx` removed.
  - Text: messages and links in about 40 files (`src`, `seo-agent/app` log and flow descriptions); guide
    `src/lib/user-guide.ts`, `src/components/guide/GuideBrowser.tsx`; icon `plug`.
  - Docs: `docs/SETTINGS.md`, `docs/seo/DECISIONS.md` (D-154).
  - Tests: new `tests/integrations-directory.test.tsx`; updated settings-area, editorial-settings, seo-settings-ui,
    settings-reorg, runtime-settings-pages, admin-nav, seo-intel-ui, x-topics.
- **Commands (local, Node 26).**
  - `tsc --noEmit`: clean. `eslint .`: 0 errors (6 warnings, all in lines this change does not touch).
  - `vitest run` (rebased on #298): 2071 passed, 1 skipped; `site-files` fails only with `SITE_CONFIG_DIR` set (known)
    and passes without it. Before the rebase one `content-export` timing assertion failed once and passed on rerun.
  - Rebased on #296–#298: Topic ranking is under Editorial planning; Research checks and Images in drafts under
    Article generation.
  - Browser: PGlite seed + `next dev` + Playwright, 29 Settings pages × 6 widths (1440 to 320): no horizontal overflow,
    no error page, every page 200.
  - SEO agent: only message strings changed (`py_compile` clean; the flow catalogue descriptions still match the web
    app's); pytest not run locally.
- **Manual steps.** None: no migration, no value changes. The SEO agent image is rebuilt on merge because its message
  strings changed.

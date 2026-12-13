## D-154 Settings in eleven categories; Integrations is the one home of every connection and credential (2026-12-04)

- **Why.** The owner's settings brief (2026-12-04) asks for a final Settings navigation of eleven categories and for
  Integrations to be the single source of truth for every external connection: credentials, OAuth, connection health,
  tests and errors in one place, with Editorial calendar and AI & SEO using those connections by reference and storing
  none of their own. After D-149, Editorial calendar held both the editorial workflow and every AI, SEO and connection
  setting, and credentials were entered in six categories.
- **Decision.**
  - Categories, in order (`SETTINGS_CATEGORIES`): General & appearance, Content & publishing (new; `publishing` is its
    alias again), Editorial calendar, Integrations, AI & SEO (new; `ai`, `agent`, `assistants`, `seo` alias here), Users
    & access, Email & notifications, Media & storage, Payments & bookings, Python practice, System & operations. Sidebar
    groups: Site & content, Connections & AI, People & delivery, Platform.
  - Headings are per category (`SETTINGS_SUBGROUPS`): Editorial calendar has Topic discovery, Editorial planning,
    Article generation, Publishing & scheduling, Promotion, Reports & history; Integrations the directory's seven
    groups; AI & SEO has AI configuration, SEO intelligence, Search engine controls, ML & retrieval.
  - **Every form that holds a credential is a section of Integrations**: social sign-in (Google, GitHub), Turnstile,
    email delivery, R2/S3, Cloudflare, Cloudflare Stream, Mux, Bunny Stream, Razorpay, Cal.com, X API, LiteLLM, MOKS RAG,
    the embeddings provider, the SEO agent and the GitHub configuration repository.
    `tests/integrations-directory.test.tsx` fails if a runtime group with a secret field, or any section outside
    Integrations, draws a password field.
  - Section ids, stores, server actions, API routes and saved values are unchanged. Where a form mixed a credential with
    a policy it was split without touching storage:
    - runtime groups split into new group ids with the same environment names: `cloudflare` (zone, token) and
      `cloudflare-purge` (policy, System & operations); `video-destinations` (the four switches, Media & storage) and
      `cloudflare-stream`, `mux`, `bunny-stream` (credentials); `rag-connection` (address, token, service name) and
      `rag` (collection, AI & SEO). No field is in two groups, so saving one never clears another
      (`saveRuntimeGroup` only writes its own group's fields);
    - SEO document tabs (`SETTINGS_TABS`) split by top-level group, which `SettingsForm only=` already saves
      separately: Data sources became Google properties (`search-console`, Integrations, now editable without the SEO
      agent), DataForSEO (`dataforseo`, Integrations), X topic spikes (`x-topic-spikes`, Editorial calendar) and Data
      sync (`data`, System & operations); Content & links became Topics & keywords (`topics`, Editorial planning) and
      Internal links & submission (`content`, AI & SEO);
    - the agent's `embeddings` group card moved from ML & retrieval to Integrations → Embeddings provider.
  - **Integrations directory** (`lib/integration-catalogue.ts`, `lib/integration-health.ts`, section
    `integration-directory`): every integration with its group, description, state, what it is missing, last success,
    last check (one store, setting `editorial_integration_tests`), webhook URL and whether its secret is set, the
    categories that use it, where its credential is kept, the access or scopes it needs, documentation, Configure (or
    Set up) and Test connection. States come only from existing checks and data (no paid request to draw it; X's test is
    its capability probe). Integrations the site cannot use (Google Tag Manager, LinkedIn, Amazon Bedrock, news APIs,
    web search providers) are listed as Not available with what to use instead, never as connected.
    - Live tests: the eight editorial checks of D-149, plus Cloudflare's zone check, the storage bucket listing,
      GitHub's repository read and the practice executor's status, through `POST /api/admin/integrations/test`
      (admins, 20 per 10 minutes, audited `integrations.integration.test`). `POST /api/admin/editorial/integrations/test`
      keeps working.
    - Each integration's own section starts with its card (fresh state, Test); each category that uses integrations
      starts with "Connections used here" (`CATEGORY_INTEGRATIONS`), which replaces Editorial calendar's Service status
      panel.
  - New read-only sections bring together values decided elsewhere, each linking to its one home: Content types &
    defaults, Comments & moderation and Titles & meta templates (Appearance draft and code), History (the editorial
    records pages), Sign-in & registration, Sender & notifications.
  - Google Search Console and GA4 keep the service account (`GOOGLE_SEO_SERVICE_ACCOUNT_JSON`, deployment Secret): no
    second credential system (no OAuth flow) was built.
- **Fixed on the way.** Hybrid RAG's test search posted to another category and lost its query in the redirect; the
  Google properties could not be edited without the SEO agent (docs/SETTINGS.md P1.6, for the properties).
- **Not changed.** No migration and no new setting: the brief's default author, default status, permalink and
  canonical defaults, content types and editorial guidelines have no setting today (they are code or records) and are
  shown as such. GSC/GA4 property pickers (`sites.list`, account summaries) and an OAuth connection are not built.

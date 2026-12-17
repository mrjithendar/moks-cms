## D-428 Measured AI search visibility and reviewed GEO / AEO suggestions (KAN-223, Phase 44, 2026-12-17)

- **Why.** Phase 44 (KAN-223): track observed mentions and citations in approved answer sources and improve how clearly
  verified pages answer reader questions. A versioned query set by intent, locale and market; permitted provider APIs
  or reviewed manual observations; each observation stores the date, provider, model where available, query version,
  canonical cited URLs, mention type and sampling coverage; linked citations, unlinked mentions, absent results and
  unavailable data are kept apart; evidence-backed suggestions (concise answers, headings, original findings,
  provenance, accurate structured data); editorial review and budget approval for paid queries. Acceptance: labelled
  fixtures (ambiguous brands, redirected URLs, duplicate links, no citation, unavailable providers); visibility
  recomputed with transparent denominators, sample counts and dates, an outage never read as zero; invented citations
  and unsupported ranking promises refused; no automated publishing. Rollback: disable collection per provider, restore
  earlier query sets, keep dated observations and editorial decisions.
- **What existed.**
  - `src/lib/seo-intel/ai-visibility.ts` (migration 0031, D-110, D-360): tracked prompts (`seo_ai_prompts`), the
    weekly `ai_visibility` job asking each enabled and configured assistant through its LiteLLM alias (Claude, ChatGPT,
    Perplexity, Gemini) or DataForSEO (Google AI Overview), one `seo_ai_answers` row per prompt, assistant and day with
    `cited` (any source on the host), `mentioned` (whole-word name), cost and error; no re-buy on the same day;
    LiteLLM's budget stops a run; costs in `seo_llm_usage`.
  - `src/lib/seo-intel/ai-citations.ts` (per-article citations on Calendar → Results), the AI visibility page, MCP
    data views `ai-visibility` / `ai-prompt` (`get_ai_visibility`, `get_ai_prompt_answers`).
  - Phase 42 eligibility (`src/lib/indexing/eligibility.ts`: published, indexable, canonical, not redirected), Phase 43
    canonical paths through redirects (`src/lib/seo-intel/attention/detect.ts`, `store.ts` `loadRedirects`), the
    technical scan's structured data checks (`faq_schema`, `custom_schema`), the review queue (`seo_recommendations`,
    `storeCandidate`: one pending suggestion per fingerprint, decided ones left alone) and `drafts.ts`
    `categoriesFor` (which categories may be drafted).
- **Gaps.** No query set or version (prompts were a flat list); no intent, locale or market; `cited` was a boolean over
  raw URLs (no canonicalisation through redirects, duplicate links kept as separate URLs, no check of site URLs that
  appear only in the answer's text, no ambiguous-name handling: a URL in the text also made it "mentioned"); an
  error answer was simply left out, with no record of coverage; no manual observations; no budget approval before paid queries (only LiteLLM's key budget); no switch per
  provider other than the settings tick; no suggestions about answer clarity.
- **Decision.**
  1. **Versioned query sets** (`seo_ai_query_set`, `seo_ai_query_set_item`, migration 0137): each version holds its
     queries with intent (informational, how_to, comparison, troubleshooting, navigational, commercial), locale,
     market (global or a country code) and an optional target page. A new version is a draft (from lines
     `query | intent | locale | market | /target`, or from the current prompts); **Approve and activate** is the
     editorial review (who and when recorded); the previous version is retired and can be **Restored**; a reviewed
     version is never deleted, only a draft can be discarded. Activation links each query to its tracked prompt so the
     existing job and per-article citations keep working.
  2. **Budget approval for paid queries** (`seo_ai_budget_approval`): an admin requests a budget for the active
     version (assistants, runs, days valid, cap). The estimate uses the highest billed cost per answer of each
     assistant in the last 90 days, or a cost the requester states for an assistant without history (never invented;
     the request is refused without one). Another admin action approves, rejects or revokes it; all audited
     (`seo.ai_visibility.budget.*`, severity notice). The weekly or manual job now **asks nothing** without an active
     reviewed version (`no_query_set`) and an approved, unexpired budget for that version with money left
     (`budget_approval_required`); it refuses a run whose estimate exceeds what is left (`budget_approval_exceeded`,
     before any call) and stops between queries when the next one would (`budget_approval_exhausted`). Spend is
     booked on the approval and the run. LiteLLM's own budget still applies on top.
  3. **Per-provider collection switches**: the existing settings tick, plus `SEO_AI_VISIBILITY_DISABLED_PROVIDERS`
     (comma list or `all`) for the deployment; and an assistant missing from the approved budget is not asked. Each
     run records what was not collected and why (`seo_ai_collection_run.not_collected`).
  4. **Observations** (`seo_ai_observation`, no foreign keys so they outlive what they came from): one per query,
     assistant and day: date, method (api | manual), provider, model, query set id and version, query, intent, locale,
     market, run, mention type, canonical cited URLs, raw cited URLs, rejected citations, sources, mention detail,
     reason when unavailable, review state. Classification (`src/lib/seo-intel/ai-geo/classify.ts`, pure):
     `unavailable` for a provider or network error (never `absent`); `absent` with a "no AI answer" flag when Google
     showed no AI Overview; `linked_citation` when a source the provider returned is on the site (canonicalised:
     scheme, `www`, trailing slash, query and fragment dropped, internal redirects followed; duplicates collapse to
     one; a grounding redirect naming only the domain counts as a citation whose page is unknown);
     `unlinked_mention` when the answer names the site (host or brand names as whole words; an **ambiguous name**
     configured with context terms counts only when one of them appears too); otherwise `absent`. A site URL written
     in the answer but not among the returned sources is an **invented citation**: stored as rejected, never counted
     as a citation or a mention. Manual observations (what an editor saw in an assistant's own interface) need a date
     not in the future, how and where it was observed, the sources shown, and citations that are among those sources
     and on the site (otherwise refused); they are stored as `pending_review` and count only once accepted.
  5. **Recomputed visibility** (`ai-geo/visibility.ts`, method `ai-geo-visibility-v1`): over accepted observations in
     the window (default 56 days) and optionally one query version; per assistant and overall: counts of each type,
     samples, answered (linked + unlinked + absent), cited share = linked / answered, cited-or-named share, first and
     last observation dates; unavailable observations are counted apart and never in a denominator, so an assistant
     with only outages shows "no answered observation", not 0%. Coverage: runs, planned, collected, unavailable,
     missing, answered share of planned. Excluded counts (pending review, rejected, outside the window) are shown.
  6. **Suggestions for editorial review** (`ai-geo/recommend.ts`, method `ai-geo-recommend-v1`, category
     `ai_answer`): only for a query whose target page passes Phase 42's eligibility check and has a body; only when
     at least `minSamples` (default 3) answered observations exist and the target is cited in fewer than half; then
     one suggestion per measured shortcoming: `concise_answer` (lead paragraph over 60 words), `question_heading` (no
     H2/H3 with at least half of the question's words), `original_findings` (no table or code example while other
     domains are cited), `provenance` (no external source or no updated date), `structured_data` (problems from the
     latest technical scan on that URL). Each carries the observations (counts, dates, assistants, domains cited
     instead) and the page facts as evidence; the expected impact starts "Not a forecast"; every text is checked
     against a ranking-promise guard (guarantee, will rank / be cited, #1, top spot, boost rankings, …) and refused on
     a match. `ai_answer` maps to no draft category, so nothing is drafted, edited or published; the suggestions wait
     in Recommendations ("AI answer clarity") and a decided one is never reopened.
  7. **Admin**: AI visibility page, expandable "Measured visibility" section (rates with denominators and dates,
     coverage, query set versions, budgets, paid runs, manual observations to review, latest observations, suggestion
     counts) with forms; API `GET/POST /api/admin/seo/ai-visibility/geo` (seoRoute: admin only, same origin, rate
     limited, audited as `seo.ai_visibility.*`); settings row `seo_ai_geo` (ambiguous names, window, minimum samples,
     suggestion cap, pause) and `SEO_AI_GEO_RECOMMENDATIONS_PAUSED` (environment wins). The MCP `ai-visibility` view
     adds `measured` (the recomputed report).
- **Rollback.** Disable collection per provider (settings tick or `SEO_AI_VISIBILITY_DISABLED_PROVIDERS`), revoke the
  budget (the job then asks nothing), restore an earlier query set version, pause suggestions. Schema:
  `src/db/rollback/0137_seo_ai_geo.down.sql` drops the query sets, budget approvals and runs and keeps
  `seo_ai_observation` (dated observations, with their query version and review decisions) and `seo_recommendations`
  (editorial decisions); the line that drops the observations is left commented for a person to run. After the
  rollback the job's code needs the tables, so it must be reverted with the code (the previous release asked every
  prompt without approval).
- **Not wired / gaps.** No provider is called in tests or by this change outside the existing weekly job. **Paid
  queries now wait for a person**: an admin must approve a query set version and a budget on the AI visibility page
  before the next run asks anything (until then the job ends `skipped`). API answers are not localised to the item's
  locale or market (the query is sent as written; AI Overview uses the DataForSEO location already configured), so
  locale and market label and filter observations. The Phase 32 experiment framework is not used (suggestions are
  editorial, not A/B tests). No metric or alert (not asked). The ambiguous-name list is empty until an admin fills it.
- **Tests.** `tests/seo-ai-geo.test.ts`: labelled fixtures (redirected URL and duplicate links → one canonical
  citation; ambiguous brand with and without context; no citation; no AI answer; unavailable provider; invented
  citation in the text and in a manual entry; grounding redirect); visibility with denominators, samples, dates,
  exclusions, coverage, version scope and outage-only assistants; ranking-promise guard; suggestion verdicts and
  evidence; no drafting category; the job refusing without a reviewed set, without or below an approved budget (no
  call made), collecting with coverage and spend, retrying only failed answers; per-provider switch; query set
  versions, duplicates, restore; manual observations reviewed before counting; suggestions for a verified page only,
  refreshed not duplicated, decisions kept, posts and drafts untouched, pause by setting and environment; admin-only
  API; migration 0137 up and down keeping observations and decisions. `tests/seo-ai-visibility.test.ts` approves a
  set and budget before its job tests.

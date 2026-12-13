## D-151 Topic ranking: the owner's weighted factors (or an evaluated model), owner-set selection, an Editorial planning crew, calendar entries with a plan (2026-12-04)

- **Why.** The brief: do not select topics just because they trend. Combine SEO signals, ML and editorial relevance in
  a configurable, explained score; fall back deterministically without ML; avoid repeats; create calendar entries
  with keywords, intent, score, sources, gap analysis, outline, slot, assigned flow and the SEO opportunity; schedule
  intelligently.
- **Decision.**
  - **Factors** (`lib/editorial/ranking-score.ts`, pure), each 0–1 or empty when the topic has no data:
    - search volume (log vs the batch's largest);
    - keyword difficulty (1 − KD/100);
    - intent fits (the owner's listed intents);
    - trend velocity (max of X's day-over-usual ratio and the news burst, log vs batch);
    - social engagement (X engagement + trend posts, log vs batch);
    - topic relevance (site topic or theme, else similarity to the site);
    - content gap (not covered, or a Search Console gap);
    - historical performance (28-day clicks per article of its category vs the best category);
    - freshness (min-max of first-seen in the batch);
    - competition (1 − Ads competition);
    - evergreen (1 − variation of 12-month searches, at least six months of data);
    - category priority (the owner's 0–100).
  - **Score.** The weighted mean over factors with both a value and a weight (`weightedScore`). A missing value is
    never a zero; no weights means not scored.
  - **Model.** With "use the topic model" and an active model (`seo_topic_models`, migration 0070; trained and
    evaluated by the SEO feedback loop), the model's logistic probability is the score. Missing factors take their
    training means, and the weighted score is kept beside it. Without a model the weights are the deterministic
    fallback.
  - **Explanation.** One sentence per topic: the top contributions, the factors without data, the method and the
    decision.
  - **Selection** (`shortlist`). Hard rejections, with the reason stored on the topic:
    - a near-duplicate of an open calendar entry or of an article published in the last year;
    - already covered by the site and not time-sensitive.

    Otherwise a topic is selected when it is at or above the owner's minimum score (empty: nothing is selected
    automatically, a person selects), in an allowed category, up to maxPerRun. A person's Select skips the score
    rules, never the repeat check.
  - **Planning.** A new code crew, `planning` ("Editorial planning crew"): one tool-less planner with an editable
    prompt and a default skill. It proposes title, primary and secondary keywords, intent, audience, angle, outline,
    gap analysis, SEO opportunity and category from the topic's own evidence. If the crew fails or skips a topic, a
    deterministic fallback plan (the topic's own words) is used and marked.
  - **Flow.** `editorial_selection_flow` (agent, its own pod, cron-able; also started after discovery when "select
    after discovery" is on): score → plan → calendar.
  - **Calendar entries.** Callback `POST /editorial/ranking/plan`, idempotent per topic (calendar fingerprint
    `topic:<id>`).
    - The entry is created with `brief.source = "discovery"`, `collection` news when time-sensitive, `primaryKeyword`,
      `secondaryKeywords`, `angle`, `seoOpportunity` and `sources`. `brief.topic` holds the score, method,
      explanation, factors and source kinds. `assignedFlow` is new_article_flow.
    - The priority score is the topic score, with evidence rows.
    - History: `topic_selected` then `calendar_created`.
    - The proposed slot comes from D-148's scheduler. Evergreen topics wait out the preparation lead; with "spread
      categories", days that already have the same category are avoided when another day fits.
    - Writing starts as `draftIfScheduled` allows. The Editorial crew reads the new brief keys.
  - **Keyword data.** "Look up keywords" adds open topics' titles and keywords to DataForSEO's existing keyword job:
    its budget and per-run limit apply, and no new metered client is added.
  - **Settings.** Setting `editorial_ranking`, section Settings → Editorial calendar → Topic ranking (agent module),
    with the ranked list and Select / Reject / Restore. Every weight, the minimum score, the cap and the priorities
    start empty.
- **Not in this decision.** Training and evaluating the topic model, and outcome labels (SEO feedback loop).

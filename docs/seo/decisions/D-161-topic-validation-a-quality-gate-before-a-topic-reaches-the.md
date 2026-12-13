## D-161 Topic validation: a quality gate before a topic reaches the editorial calendar; an article that already ranks gets the suggestion instead (2026-12-04)

- **Why.** The owner asked for a gate that checks a topic before it is added to the calendar, so only valid ones get
  there, and that suggests updating an existing article (in Content audit or Technical SEO) when one already covers
  it. The trigger: "Next.js vs Traefik: Different Layers, and How They Fit Together" came from a Search Console content
  idea for "next.js vs traefik" (46 impressions in three weeks, no clicks). It scored 90% because the factors without
  data are left out (D-151), was planned, drafted and given images, and then failed validation. Search Console already
  showed that query on /projects/nextjs-site-on-kubernetes at position 10.5: the right action was to answer it on that
  page. None of the existing checks catch this before the calendar: selection rejects repeats and topics at least 0.86
  similar to an article (this one was 0.62), the research gate (D-152) runs while writing, and the cannibalization
  check (new_article_flow) is a warning on the draft that compares titles and keywords.
- **Decision.**
  - **Where.** Inside `shortlist` (lib/editorial/ranking.ts), after a topic passes the owner's rules and before it is
    selected, so the planning crew, the calendar entry and the draft are never made for a topic that is not valid. A
    person's Select is validated too. A topic the gate does not pass does not take a place under "At most per run".
  - **Search Console.** The topic's queries are its title, keywords, a content idea's target query and a Search
    Console gap's queries. They are matched with the site's Search Console queries over the window the SEO rules use
    (28 days to the latest synced day), ignoring word order, stop words ("vs", "and"), dots inside words ("next.js" =
    "nextjs") and a plural s. When one published article ranks in the top 20 for one of them (the same boundary as the
    content-gap rule, now `TOP_POSITIONS`), the topic is **routed**: a pending `content_update` recommendation on that
    article ("answer the query here instead"), with the impressions, position, clicks and the topic as evidence. Content
    audit's Open recs counts it, Recommendations lists it, and approving it lets a draft act on it as
    `striking_expansion`. Two or more articles in the top 20: a `cannibalization` recommendation (decide which one
    should rank), shown on Technical SEO under "From topic validation". A page that is not an article (home, a tag
    page) does not stop a topic.
  - **Demand.** Minimum Search Console impressions (28 days) and minimum monthly search volume, both empty (not
    checked). A topic passes when it meets either minimum that is set. When a minimum is set and the topic has neither
    impressions nor search volume, the owner chose what happens: let it through (default, the old behaviour) or reject
    it. A topic below the minimum is rejected before anything is routed, so a query with almost no demand does not
    become a recommendation.
  - **News.** Time-sensitive topics are only checked for repeats: a new event has no search history yet.
  - **Add anyway.** On Editorial calendar → Topics, a topic the gate routed or rejected can be added anyway (Topics →
    Update instead / Rejected). The override (who, when, reason) is kept on the topic and audited
    (`editorial.topic.override`), and selection starts for it. The repeat check still applies.
  - **Storage** (migration 0072). `seo_topic_candidates.validation` (the verdict: outcome, reason, each check, the
    article and competing articles, demand, window, the override), `validated_at`, `recommendation_id`, status
    `routed`. A routed topic seen again by discovery stays routed. Its content idea is dismissed (not suggested again).
    `storeCandidate` (lib/seo-intel/recommendations.ts) is now the one way a recommendation is written, shared by the
    daily rules and the gate; a recommendation someone already reviewed is linked as it is, never reopened.
  - **Settings.** `editorial_validation`, Settings → Editorial calendar → Topic validation (Editorial planning). Off by
    default: with it off nothing changes.
  - **Seen where.** The calendar brief carries the verdict (`brief.topic.validation`). editorial_selection_flow's score
    step logs how many topics went where and why each one did not reach the calendar. Metric
    `moks_editorial_topic_validation_total{outcome}`; `moks_editorial_topics{status="routed"}`.
- **Not in this decision.** The checks that need research (is the premise true, can the topic carry an article, are
  there enough sources), done by a Topic validation crew in its own flow, and coverage judged on the articles' full
  text (moks-rag) instead of Search Console only. The content-gap rule still compares a query with an article's title
  and tags only, which is how this content idea was made.

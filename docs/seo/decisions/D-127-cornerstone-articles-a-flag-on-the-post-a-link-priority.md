## D-127 Cornerstone articles: a flag on the post, a link priority after the cut-off, a stale reminder (owner plan 2026-12-03)

- **Why.** The owner's SEO/CMS gap plan (item 10): mark the site's key articles so internal linking favours them and so
  they are not left to go stale.
- **The flag.** `post.cornerstone` (migration 0050, `boolean not null default false`), set in the post editor (Search
  appearance → Cornerstone article). It is a row field, not frontmatter: readers never see it, it is not in the public
  content schema, and changing only it is not a visible change (no Cloudflare purge, no IndexNow, no RAG sync). It is
  saved through the normal save path (`updatePost`: permission, version check, revision, audit), so whoever may edit a
  post may flag it, as with noindex. The posts list filters by it ("Cornerstone only") and marks such posts; the REST
  API returns and accepts `cornerstone`.
- **Link priority.** `links.cornerstoneBonus` (Settings → Search & SEO → Content & links) is added to a cornerstone
  target's score after the relevance cut-off, like the series and orphan bonuses. It only reorders targets that already
  qualify; it never lets a below-cut-off target in, and every limit still applies (docs/seo/INTERNAL_LINKING.md). It
  starts empty (null) = no bonus: the owner sets the number (rule: no preset values). Orphans are still tried first. The
  SEO settings form gained "optional numbers" (`OPTIONAL_NUMBERS` in settings-meta.ts): an empty field saves null, not 0.
- **Stale reminder.** "Substantively updated" is the post's existing update date: `updated_at`, falling back to
  `published_at`. It moves only when an editor ticks "Substantive update" when saving a published post, or when an
  approved SEO draft is published as substantive; autosaves (the `autosave` table) and ordinary saves (`saved_at`)
  never move it. A published cornerstone article whose date is `thresholds.cornerstoneStaleDays` (default 180, the
  owner's number; 0 = off) or more days old is:
  - a recommendation, category `cornerstone_stale` (rule `cornerstone_stale.days_since_update`; fingerprint includes
    the date, so after a refresh the next reminder is a new one). Its AI draft category is `freshness`. A pending,
    unreviewed reminder that a run no longer produces (the article was updated, unflagged, unpublished, or the setting
    changed) is deleted by that run, unless an SEO draft names it; reviewed ones keep their decision.
  - listed in the weekly and monthly briefings (`staleCornerstones`, `cornerstoneStaleDays` in the payload; computed
    at generation, not limited to the period): admin report page, email text, CSV, and the agent's PDF and narrative
    facts (seo-agent `reports_pdf.py`, `crews/report.py`). Briefings stored before this have no such list.
- **Not changed.** The v1 related-article candidates (`internalLinkRule`), the 18-month `freshness` audit finding and
  the ML priority model's category features (`seo_ml/priority.py`; a `cornerstone_stale` outcome has no category
  one-hot, like any category the model was not trained on).

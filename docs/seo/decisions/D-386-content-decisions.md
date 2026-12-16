## D-386 One content decision for every topic and article: create, update, merge, expand, refresh or retire (KAN-163, 2026-12-16)

- **Why.** Enterprise hardening requirement 11 (Jira KAN-163, epic KAN-158). Five vocabularies described what to do
  with a piece of content, each in its own place: the topic validator's `Outcome` (valid, update_existing, technical,
  rejected), the topic's `TOPIC_OUTCOMES` (new, valid, invalid, held, failed, merged, refresh), the Results page's
  `OUTCOME_ACTIONS` (consolidate, refresh, review_intent, improve_article, add_internal_links), the maintenance scan's
  `MAINTENANCE_STATUSES` and the seo-agent ranking's `STRATEGIES`. Nothing said, in one word with a reason, what should
  happen to an item, and nothing stopped a rule from implying an unpublish or a redirect.
- **What changed.**
  1. `src/lib/editorial/decision.ts` (pure, no database, model or clock; version `decision-v1`): `ContentDecision`
     = create | update | merge | expand | refresh | retire, and a table from every value of the five vocabularies to
     one decision (or none where nothing is decided yet: a new or failed topic, a current article). The existing values
     and what is stored under them do not change. `seo-agent/app/topic_ranking.py` `CONTENT_DECISION_OF_STRATEGY` /
     `decision_of` holds the strategy table; tests in both languages read the other file so the two cannot drift.
  2. Topic rules (`decideTopic`), first match: merged into an open topic or calendar entry, or a KAN-160 intent merge →
     merge; routed because several articles compete → merge (proposal in Technical SEO); routed to the article that
     ranks → update; valid, held or scheduled → create (a person's own topic kept despite an overlap says so); an
     article already answers it → update; rejected → retire (the topic is not pursued; nothing published changes).
  3. Article rules (`decideArticle`), first match, from the measured windows (`seo_topic_outcomes`), the overlap with
     other articles, the maintenance status and the article's age: a failed verification (broken example, correction
     proposed or awaiting approval) → update; documentation changed or potentially outdated → update; 3 or more shared
     search queries with another article → merge; over a year old, not news, no clicks and under 50 impressions in the
     latest window → retire only when it is known that no site links to it, otherwise refresh (a decayed article with
     backlinks is refreshed, never retired); the Results page's decay rule or the scan's refresh_recommended → refresh;
     the Results page's other suggestions → expand (improve_article) or update (review_intent, add_internal_links);
     over a year old with no other signal → refresh; otherwise no decision. Each decision carries a one-sentence
     reason, the rule key and the inputs it read.
  4. Storage (migration `0112_content_decisions.sql`, additive): `content_decision` (checked against the six values),
     `content_decision_reason`, `content_decision_inputs` (jsonb) and `content_decision_at` on `seo_editorial_calendar`
     and `seo_topic_candidates`, and `content_decision_proposal` (jsonb) on the calendar item. A topic's decision is
     written in the same statement that stores its validation; a published article's by the daily
     `content_maintenance` job after its scan (`refreshArticleDecisions`, the 500 newest published items, only rows
     whose decision or reason changed). Per-article backlinks are not measured (DataForSEO backlinks are site-wide), so
     `referringDomains` is passed as unknown and no article is proposed for retirement yet.
  5. Calendar → an item's details open with "Content decision: …" (expandable part, no new page or tab): the reason,
     the inputs and one contextual action. Propose (`POST /api/admin/editorial/items/{id}/decision`, admins only,
     same-origin, rate-limited, audited as `editorial.item.decision.propose|confirm|dismiss`) turns an article decision
     into a pending suggestion in the existing review queue (update → `content_update`, expand → `striking_distance`,
     refresh → `content_decay`, merge → `cannibalization`, which is never drafted automatically; one fingerprint per
     article and category, so proposing again is idempotent) or, for retire, only a note on the item. Merge and retire
     then wait for an admin's Confirm, which records who confirmed and when and nothing else. Nothing in this decision
     unpublishes, redirects, rewrites or deletes content: a person does that in Posts.
  6. Observability: `moks_editorial_content_decision_total{subject,decision}` (decisions made or changed) and
     `moks_editorial_content_decision_proposals_total{decision,action}`; the scan logs `content decisions refreshed`
     with its counts. MCP `list_calendar` returns each item's `content_decision`, `content_decision_reason` (wrapped as
     untrusted content: it quotes article titles) and `content_decision_proposal`.
- **Compatibility.** Nullable columns; nothing existing is rewritten. An older web app ignores the columns; an older
  seo-agent's MCP passes the new fields through.
- **Not changed.** The finder stays paused (the owner's choice); no new service, model call or paid data; validation
  verdicts, scheduling, drafting, publishing, the Results page's suggestion rules.
- **Rollback.** Revert the PR, then run `src/db/rollback/0112_content_decisions.down.sql`. Review-queue suggestions a
  proposal created stay as ordinary pending suggestions.

## D-385 A topic that asks the same as an existing article, topic or calendar entry is not written twice (KAN-160, 2026-12-16)

- **Why.** Enterprise hardening requirement 10 (Jira KAN-160, epic KAN-158): detect keyword cannibalization, duplicate
  topics and overlapping search intent before writing. Duplicates were found by title words only
  (`isNearDuplicateTitle`, threshold 0.65): "Karpenter on EKS" and "EKS autoscaling" share one word, so both reached the
  calendar; the strategist's `overlapPath` and the owner's Search Console check (behind its switch) caught some, but
  nothing compared what two titles ask a search engine.
- **What changed.**
  1. `src/lib/editorial/intent.ts` and its mirror `seo-agent/app/intent.py` (deterministic, no model, version
     `intent-v1`): a title's signature is its intent class (how-to, troubleshooting, comparison, news, list,
     informational, by rules), the products it names (the first is its primary entity), its versions and its terms, with
     what a product implies (Karpenter, Cluster Autoscaler, HPA and KEDA are autoscaling). Two titles overlap when, in
     order: they do not name different versions; their intents are compatible (the same, or informational beside a
     narrower one; never a comparison beside anything else); they share a product when both name one; they share two
     terms; and 0.55 × term containment + 0.25 × intent match + 0.2 × support ≥ 0.75. Support is the strongest of the
     titles' term overlap, the moks-rag similarity of the existing article and 1 when that article already gets Search
     Console impressions for the topic's queries. Titles alone reach the threshold only when every term of the shorter
     is in the other with the same intent; a looser match needs the RAG or Search Console evidence.
  2. One fixture, `seo-agent/tests/fixtures/intent_overlap.json` (8 signatures, 10 overlapping pairs with their scores,
     10 distinct pairs with the rule that keeps them apart), is read by `tests/editorial-intent.test.ts` and
     `seo-agent/tests/test_intent.py`, so the two languages cannot drift.
  3. Validation (`validationResultCallback`): a valid topic, not already merged, is compared with the published
     articles, the older open topics (the order `duplicateIn` keeps) and the calendar entries no topic stands behind.
     The best match decides: an article → the topic is routed to Content audit to update that article
     (`content_update.topic_research`, the recommendation the strategist's overlap already used: no new rule); an open
     topic → merged into it (its sources added); a calendar entry → merged into it. A person's own topic keeps its
     verdict and only shows the overlap. The result is stored on the topic as `validation.intentOverlap` (outcome
     `update_existing`, `merge` or `kept`, score, target, signature, reason), feeds the existing-articles or duplicates
     check (still twelve checks), the audit records (`editorial.topic.routed` / `editorial.topic.merged`) and the metric
     `moks_editorial_topic_intent_overlap_total{outcome}`. Calendar → Topics shows the reason on the topic.
  4. The seo-agent sends the moks-rag matches it already found (`overlaps`: path and similarity) with each result, and
     gives the strategist each topic's signature and, per close article, whether it asks the same.
  5. Discovery (`saveCandidates`) compares a new candidate's title with the calendar and recent published titles too:
     an overlap is kept as an invalid topic (check `intent_overlap`) and recorded through D-378's decision accounting as
     `already_covered` with the rule `same_search_intent` (detail: score, intent, version). No second mechanism.
- **Follow-up, intent-v2 (2026-12-16).** The KAN-176 regression dataset found duplicate-topic-09: "Reduce EKS costs
  with Spot instances" and "Cutting Amazon EKS spend using Spot capacity" shared only EKS and Spot (score 0.67 with
  Search Console evidence). Cost words (spend, spending, expense) now read as `cost`, saving words (reduce, cut, lower,
  trim, slash, save, minimize and their forms) as `reduce`, and "Spot instances/capacity/nodes/VMs/fleet" as `spot`, in
  both languages; the version is `intent-v2`. The pair now scores 1.00 on titles alone; the ten distinct fixture pairs
  stay apart. Older stored overlaps keep `intent-v1`.
- **Compatibility.** No migration (JSON on the topic). `overlaps` is optional: an older seo-agent sends none and titles
  alone are compared; an older web app drops the field. An older web app has no `intentOverlap` to show.
- **Not changed.** The finder stays paused (the owner's choice); no paid data (Search Console and moks-rag only, both
  already read); validation verdicts that were not valid, scheduling and publishing.
- **Rollback.** Revert the PR. Topics already routed or merged keep their state; a person can mark one valid again.

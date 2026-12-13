## D-181 Calendar publication through publish_flow, seven publication requirements, a person's approval, and five lifecycle fields (Phase 8, 2026-12-06)

- **Why.** Owner brief "Phase 8: publication pipeline and editorial lifecycle enforcement" (2026-12-06): publish_flow
  publishes calendar posts only when they are eligible, idempotently and verified; five independent lifecycle fields
  with valid transitions and history; "do not weaken any previously implemented quality or approval requirements".
  Owner answers: a new setting **Require a person's approval to publish**, on at release, which the owner may switch
  off; and every calendar item needs validation (valid, or a person's override with a reason), news and person-added
  items included.
- **Seven requirements, one check** (`lib/editorial/eligibility.ts`): validated topic, complete article, quality checks
  (the existing `publishIssues`, plus Phase 7's `qualityGate` when Quality review is on), visual audits (Phase 7's
  `visualAuditGate`: the image checks; one failure is reported once, under 3 or 4), a person's current approval, a
  confirmed and due schedule, no other publication. Run when a person schedules or publishes a calendar post (their save is
  their approval), when the automation would schedule, at the publish tick, at the claim and at the publish. Reasons
  are words with their requirement and kind: wait (stays scheduled), hold (back to draft, `validation_failed`, as
  D-148), refuse (back to draft).
- **Approval** is an admin signed in as themselves (email label; never the automation label, a flow, the SEO agent or an
  API key), bound to `editorial_content_hash(post)` and to the approver still being an admin. A person's Schedule (D-94)
  stays an approval; existing person-scheduled posts keep theirs (backfill, admins only). Under "Fully automated" an
  item now waits at Validated for an approval before it is scheduled (with the setting on). The review queue's Approve
  & publish (D-147 crew articles) is the approving admin's approval. **One approval for both reviews:** Approve in
  Pipeline → Publication on an item waiting in the quality review (D-180 `ready_for_review`) runs `approveQuality` first
  (refused with the failures unless every mandatory check passed on this version), and an admin's Approve in the
  quality review records the publication approval too (source `quality`); an API key's approves the checks only.
- **publish_flow calendar mode.** The web tick records an attempt (`seo_publications`) and starts publish_flow with
  only its id (trigger `publication`, `POST /editorial/publications/{id}/start` on the agent); the flow claims,
  publishes and verifies through web callbacks that check eligibility again. Nothing else can start it with that
  trigger (`check_kickoff`, `FlowSpec.admits`, the generic kickoff takes cron/manual only, MCP cannot). The web app owns
  every post write (pods have no internet, D-114). Without the agent, or when an attempt was lost, the web app claims and
  publishes itself. Idempotency: one attempt in progress per item and one published row per post (unique indexes);
  the publish commits the post and the attempt together; a repeated publish replays its result; leases (10 min
  pending, 5 min claimed) are recovered by the editorial tick. Verification: status, canonical (the post's override),
  indexable, title, meta description and og:title, JSON-LD; a final failure audits and alerts, the post stays
  published.
- **Lifecycle.** `topic_state`, `validation_state`, `draft_state`, `asset_state`, `publication_state` derived from facts
  (pipeline state, post, candidate validation, approval, attempts) by one function, stored with a compare-and-set,
  every change in `seo_lifecycle_events` (out-of-order changes recorded and counted, never blocked: the facts win).
  The calendar date (topic `scheduled`) and the publication (`publication_state`) are separate. People's actions in
  Pipeline → Publication: approve, reject (reason), mark topic validated (reason), retry, cancel (before publishing
  starts), check the live page; transitions the table does not allow are refused in words.
- **Validation source.** `seo_topic_candidates.validation_status` (D-178); `processing` while a validate run holds it.
  Items with no valid candidate (news topics, items a person added, items from before D-178) need a person's override.
- **Asset state follows the visual audit**: running while a check run is open, blocked when a mandatory image check
  failed or is unverified on the current version.
- **Not done here.** Unpublishing stays in the post editor (a published publication never moves again in the
  lifecycle).
- Migration `0078_publication_lifecycle.sql` (needs 0075's `validation_status`; adds `publication` to
  `seo_flow_runs_triggered_by_check`, keeping 0074's list); rollback `src/db/rollback/0078_publication_lifecycle.down.sql`.

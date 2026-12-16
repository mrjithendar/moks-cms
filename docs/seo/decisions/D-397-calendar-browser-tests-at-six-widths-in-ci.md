## D-397 Calendar browser tests run at six widths in CI (KAN-167, 2026-12-16)

- **Why.** The admin must work from 375 to 1920 px without sideways scrolling and from the keyboard (Phase 03,
  KAN-145). Phase 15 recorded that no browser check had run: Playwright had two projects (375 and 1440 px), needed a
  locally installed Google Chrome and no workflow ran it, so a layout that overflowed at 768 or 1024 px, a long title
  that pushed the table wider than the screen, or a menu that trapped focus could ship unseen.
- **What changed.**
  1. `e2e/viewports.ts` holds the six widths (375, 390, 768, 1024, 1440, 1920). `playwright.config.ts` builds one
     project per width. The older specs still run on `mobile` (375) and `desktop` (1440) only, under the same names
     they branch on; the four new widths run only the Calendar spec. `E2E_CHANNEL=chromium` uses Playwright's own
     Chromium where Chrome isn't installed.
  2. `e2e/calendar-responsive.spec.ts`: the list at each width (no page-level or table-level sideways scroll, a 107
     character title with a long unbroken word stays on screen, one Calendar entry in the menu with no children); a
     row's details and the Run Automation menu opened, used and closed from the keyboard, with Escape returning focus;
     a written draft approved for publication from its details by the seeded admin. Each test saves a full-page
     screenshot per width.
  3. `scripts/e2e-seed.ts` adds the long-title item and one written draft per width at `content_validated`, stepped
     through the lifecycle in order. Seeding is idempotent (fingerprints) and the local worker stays off, so nothing
     moves the items during a run.
  4. `scripts/e2e-ci.sh` runs seed, fake services and `next start` on a throwaway PGlite and runs Playwright. It
     refuses to run with `DATABASE_URL` set or `APP_ENV=production`, and makes throwaway secrets when none are given.
  5. CI job `e2e` in `ci-moks-cms.yml` (GitHub-hosted runner, cached Chromium) runs the Calendar spec on every pull
     request and uploads screenshots, the HTML report, traces and server logs as artifact `e2e-calendar-<PR>-<attempt>`.
- **What the first runs found.** At 768 px, beside the 256 px menu, the Calendar list was 34 px wider than its box, so
  the list scrolled sideways inside it. Below 1024 px the Priority column now moves under the title with type,
  category, source and validation ("High priority"), and the scheduled date may wrap; from 1024 px the columns are as
  before. The spec also signed in for every test and met the sign-in limit (5 a minute); it now signs in once per
  width. The limit is unchanged.
- **Non-blocking first.** `scope` doesn't wait for `e2e`, so a failure shows on the PR without stopping a release.
  Making it required is an owner step: add `e2e (Calendar, six widths)` to the master ruleset once it has been green
  on a few PRs.
- **Safety.** Fake services only (Claude and IndexNow fakes on :3199), a local database, no production credentials,
  no secret in the job. Nothing is published to the site.
- **No migration.** Rollback: delete the `e2e` job (or revert the commit).
- **Tests.** `tests/e2e-browser-coverage.test.ts` (six widths, config built from them, seed and CI job wired, actions
  pinned, release not waiting on the job) fails on master and passes here. Browser results come only from the CI job.

### Part 2: the whole editorial workflow, end to end, in isolation (the independent review's section 4)

- **Why.** Each stage had its own tests, but nothing ran one topic from discovery to maintenance, so a fault between
  stages could ship unseen. The review asked for the whole path with representative fixtures, its failure scenarios,
  and proof that no failed critical quality check can lead to automatic publication.
- **What changed.** `tests/editorial-workflow-e2e.test.ts` (vitest, PGlite with every migration) runs one topic through
  Discovery, Validation, Content decision, Scheduling, Research, Writing, Images, Lab, Quality, Approval, Publishing,
  Live verification and Maintenance through the web app's own entry points: the callbacks each agent flow calls, the
  worker ticks (`editorialTick`, `publishDuePosts`, `publishRequestsTick`, `publicationSweep`) and a person's actions.
  Then the review's failure scenarios, the key assertion and controls:
  1. Missing research evidence (research gives up: research_failed; a draft from an insufficient brief: research_sources
     fails), contradictory sources (claim_evidence contradicted), fabricated personal experience (a first-hand claim
     with no Lab run or author note: claim_evidence), incorrect technical instructions (the reviewer's major technical
     issue and the crew's fact-check error: technical_accuracy and factual_evidence), failed Lab execution
     (execution_evidence), interrupted writing then Resume from the research checkpoint, duplicate callbacks (schedule
     commit, draft save, check result), budget exhaustion (a check stopped by its budget is unverified; a drafting run
     paused on budget stops at generation_failed), stale approval (an edit after approval: approval_stale), failed
     publishing (five attempts with backoff to publish_failed, then a person's Retry publishes). Each failure then runs
     every automatic path for two simulated days and asserts the post is not live and no attempt published it.
  2. The key assertion: each of the seven critical checks failed, with the quality gate on and off, found before and
     after the post was scheduled (28 cases), under the most permissive automation (auto policy, no approval required,
     approved anyway): eligibility holds it (`quality_failed`, kind hold) in schedule and publish mode, and no
     automatic path publishes it. Also a person's Publish queued while the checks ran is not carried out once a
     critical check fails.
  3. Controls: with nothing failed, the same automation does publish (gate on and off, and the queued Publish), so the
     blocking tests are not passing by doing nothing.
- **What it found.** With the quality gate on, a scheduled post never published by itself. The quality content hash
  (`quality/facts.ts contentHash`) included the post's publication time, and scheduling sets it, so every check run
  became stale the moment the post was scheduled; eligibility then waited (`quality_pending`, "they run again") but
  nothing runs the checks again for a scheduled item. With the gate off, the stored run was ignored after scheduling
  and the rules ran again in memory. Fix: the publication time is not content, like the status, version and update
  time the hash already left out, and like the publication approval's own hash (`editorial_content_hash`). A post
  with no publication time hashes exactly as before, so runs made before scheduling stay current; a run stored while
  the post already had a publication time is still accepted (`contentHashes`, `isCurrentHash`), so nothing that was
  current becomes stale. Every content change still makes both stale.
- **Isolation and what is not covered.** Real: the database and all web-app code. Stubbed: the SEO agent (a fetch stub
  records each kickoff; the test calls the callback the flow would call), LiteLLM's model list, R2, finished image
  jobs, the Lab transcript (as draft_topic_flow sends it), the package registry and the live site (a localhost
  origin). Not covered, and not faked: the agent's own flows and crews, real model output, the real Lab sandbox,
  real image models and the real public site; those are seo-agent's pytest suite, the browser job and the owner's
  production checks. The 28 key cases mark the run's stored check row failed rather than trip each check from
  content, so all seven critical checks are covered the same way; four of them (claim_evidence, execution_evidence,
  research_sources, factual_evidence) are also tripped from real input in the scenarios above.
- **Seen on the way.** A paraphrased evidence sentence with the same three numbers ("A 90-day certificate is renewed at
  60 days by default, which leaves 30 days to notice a failure.") judged the claim "Rotating every 90 days, with
  renewal at 60 days, leaves 30 days to notice a failure." contradicted (quantity_compare). Reported to KAN-164; the
  fixture uses the claim's own words as evidence and the code was not changed here.
- **Safety.** No production access, no network but stubs, no credentials. No migration. Rollback: revert the commit
  (the hash change is backward compatible both ways for posts without a publication time).

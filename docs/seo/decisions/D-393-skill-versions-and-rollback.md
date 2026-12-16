## D-393 Your skills keep every version, preview through the agent, and roll back (KAN-183, 2026-12-16)

- **Why.** KAN-183 (requirement 18): skill edits must be versioned, previewable and reversible. The admin skills
  (D-96, table `seo_agent_skills`) kept only an integer counter: an edit overwrote the text and the old one was gone.
  The versioned registry skills (D-183) already have immutable versions locked by a hash, assignments, preview and test
  runs, but their text changes only through code review, never on a page.
- **One store for edits.** New edits all go to the admin skills; the registry text is never edited in the admin. So
  there is still one store for new edits, now with its history beside it. No second skills page, no new menu item.
- **What changed.**
  1. Migration `0115_skill_versions.sql`: table `seo_agent_skill_versions` (skill_id, name, version, description,
     instructions, agents, tags, sha256 of the instructions, change = backfill/default/create/update/reset/rollback,
     rolled_back_from, created_at, created_by; unique (skill_id, version)). A trigger refuses every UPDATE and DELETE,
     so versions are immutable. It has no foreign key, so a deleted skill's history stays. Every existing skill is
     backfilled as its current version (`change = 'backfill'`).
  2. `src/lib/seo-agent/skills.ts`: create, update, reset and the shipped defaults write the skill row and its version
     in one SQL statement (data-modifying CTEs), so they cannot drift. Updates check the version they read
     (`where version = …`): a concurrent change gets 409 instead of a lost write. Enable/disable is not content and
     writes no version.
  3. `rollbackSkill` writes the chosen version's text again as a new version (`change = 'rollback'`,
     `rolled_back_from`), revalidated against today's agents; audit `seo.skill.rollback` with from, to and sha256.
     Restoring the current text is a no-op. A version naming an agent that no longer exists gets 409 with the issues.
     `expectedVersion` refuses a roll back when the skill changed after the page was loaded.
  4. Routes `GET /api/admin/seo/skills/[id]/versions` (paged, newest first), `POST …/rollback`, `POST …/preview`
     (admin only, same origin, rate limited). Preview sends the version to the SEO agent's new
     `POST /skills/admin/preview`, which is the registry's own preview (`SkillRegistry.preview_admin`): same rule,
     same decision (loaded, conditional, skipped, not assigned), same `<skill>` block and limits as a run.
  5. Your skills: each skill has an expandable "Versions, preview and roll back" section (no tabs, no new page).
- **Runs.** A crew fetches the admin skills when it starts. A roll back reaches the next run; a run already going keeps
  the text it started with. The run records the skill as `name@vN` with the sha256 of its text, so the version used
  is in `crew_skill_executions`.
- **Not done here.** A dry test run for an admin skill (registry skills have one, `skill_test_flow`); the retired News
  Desk defaults stay as D-365 left them (marked retired, deletable by hand), and their history now survives deletion.
- **Tests.** `tests/skill-versions.test.ts` (history, immutability, pagination, backfill, roll back and audit, next
  served text, no-op, refusals, removed agent, concurrent change, routes and admin-only, migration up/down);
  `seo-agent/tests/test_agent_admin.py` (preview shape and decisions, the next run uses the rolled-back text and
  records its version, the endpoint).
- **Rollback.** Revert the commit and run `src/db/rollback/0115_skill_versions.down.sql`. The skills table is
  unchanged by the migration, so the current text of every skill stays.

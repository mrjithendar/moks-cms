## Topic discovery changes the owner chose, by migration 0109 (D-372, Phase 04, 2026-12-16)

The owner chose every recommendation of the Phase 04 production readiness review. Migration 0109 applies them:
project feeds on and the GitHub API sources they replace off, two DataForSEO seeds replaced by four specific ones,
two X discovery searches once a day, and 10 X spike topics instead of 14. It applies only where the seed keywords are
still the seven reviewed, keeps values edited by hand since, and records the values before in `audit_log` for the
manual rollback. Topic discovery stays as the owner set it (stopped).

Files: `src/db/migrations/0109_discovery_owner_choices.sql`, `src/db/rollback/0109_discovery_owner_choices.down.sql`,
`tests/migration-0109.test.ts`, `docs/seo/decisions/D-372-discovery-owner-choices.md`,
`docs/engineering/topic-discovery-yield.md`, `docs/engineering/implementation-progress.md`.

Commands and results: see the pull request.

Manual steps: none. The owner switches the topic finder back on when they want the after-window measured.

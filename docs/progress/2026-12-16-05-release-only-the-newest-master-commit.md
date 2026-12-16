## Releases deploy only the newest master commit (Phase 02, from the Phase 15 review, 2026-12-16)

### Before

Each merged pull request ran its own release. Publishes ran one at a time, but each moved `:latest` to its own build
without comparing commits, so when merges came close together the release that published last went live, even from
an older merge. The Phase 15 review of Phases 08 to 14 flagged it as a latent race. Whether it ever left an older image live was not
checked: the registry's image configuration cannot be read from the session that made this change.

### After

- Releases share one concurrency group for namespace jithendar (`moks-cms-release-jithendar`): one at a time, never
  cancelled half way, and a newer waiting release replaces an older one.
- `scope` releases nothing when its commit is no longer the newest of `master`; the newer merge's run releases it.
- Every release builds each image changed since its `:latest`, including after a docs-only merge, and then runs lint
  and the tests itself, so an earlier change is never left behind by a skipped run.
- `publish` moves an image's `:latest` only forward along `master` (`scripts/release-guard.py publish`); a newer
  `:latest` is kept with a warning.

Decision: D-362.

### Tests

`scripts/tests/test_release_guard.py`: 9 tests (newest commit, unreadable tip, forward, same commit, older release
refused, other line of history refused, unknown live commit, output lines, and a throwaway git repository for the
real ancestry check). The whole `scripts/tests` suite: 27 passed. actionlint 1.7 reports nothing for
`ci-moks-cms.yml`. The workflow change itself is exercised by this pull request's own merge release.

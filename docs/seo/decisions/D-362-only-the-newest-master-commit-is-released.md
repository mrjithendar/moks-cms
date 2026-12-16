## D-362 Only the newest master commit is released, and :latest never moves back (Phase 02, 2026-12-16)

- **Why.** The Phase 15 review of Phases 08 to 14 found a latent race in `ci-moks-cms.yml`: every merged pull request
  ran its own release, and job `publish` moved `:latest` to whatever that run had built. Concurrency kept one publish
  at a time, but nothing compared commits, so when several pull requests merged close together (six between 01:43 and
  01:47 UTC on 2026-12-16), the publish that finished last won even if it came from an older merge, and `rollout`
  then deployed that older image. The review reported it as a risk; whether it ever happened was not checked.
- **What changed.**
  1. *One release at a time per environment.* A run for a pull request merged into `master`, and a manual run from
     `master`, join one concurrency group, `moks-cms-release-jithendar`, never cancelled half way. GitHub keeps at most
     one run waiting in a group and lets a newer one replace it, so a burst of merges ends with one release of the
     newest commit. Runs for open pull requests, and for pull requests closed without merging, keep their own groups,
     so they never replace a release.
  2. *A stale run releases nothing.* Job `scope` reads the newest commit of `master` (`gh api .../commits/master`). When
     its own commit is no longer the newest, it builds and publishes nothing and says so in the summary: the newer
     merge's run releases that commit and everything before it. If the newest commit cannot be read, the run releases
     its own commit, as before.
  3. *A merge that changes no image still releases what is not live yet.* Before, `scope` skipped images for a pull
     request that touched none (a docs change). With (2) that could strand an earlier change whose own run was
     replaced or skipped, so every release now builds each image whose code changed since its `:latest` (the D-117
     rule it already used for manual runs and image pull requests). Lint and the tests then run in the release itself,
     because the pull request's own checks did not cover that code.
  4. *`:latest` only moves forward.* Before moving an image's `:latest`, `publish` reads the commit `:latest` holds
     (`scripts/published-sha.sh`) and moves it only when that commit is the release's own or one of its ancestors
     (`git merge-base --is-ancestor` in a full clone). A newer commit, or one on another line of history, is kept and
     the job warns; `:pr-<n>` and the crews' `:sha-<commit>` are still pushed. A `:latest` whose commit cannot be read
     or is unknown to the clone is moved, as before, since nothing shows it is newer.
- **Rollout.** `rollout` still sets the workloads to what `:latest` is by digest. Since `:latest` never moves back and
  releases run one at a time, a rollout never deploys an older commit than the one before it. It does not read the
  commit a running pod was built from; a manual `kubectl set image` to a newer image would be replaced by the next
  release's `:latest`, as before.
- **Code.** `scripts/release-guard.py` (the two decisions, standard library only) and
  `scripts/tests/test_release_guard.py` (run by job `check`: `python3 -m unittest discover -s scripts/tests`).
- **Trade-offs.** Merges now release one after another, not side by side; a burst ends in one release of the newest
  commit rather than one per merge. A manual run waiting in the group can be replaced by a merge's run (which releases
  whatever changed since `:latest`); start it again for an image you want rebuilt regardless. A commit pushed straight
  to `master` (no pull request) still builds nothing, and a run whose merge is no longer newest leaves it to the next
  merge's run.
- **Rollback.** Revert the pull request: the workflow returns to one release per merge. No data or cluster state is
  involved.

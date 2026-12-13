## A release is a rolling update, not a restart (D-167, 2026-12-04)

- **Why.** The owner: "moks-cms should rolling update not restart". The D-166 release (website only) restarted all five
  workloads in namespace jithendar, including the practice executor and the SEO agent, whose images had not changed.
- **What changed.** Job `restart` → `rollout`: it resolves `moks-cms:latest` and `moks-cms-runner:latest` to digests
  (ghcr.io, anonymous), then `scripts/rollout-update.py` sets the containers that run either image to
  `<image>@sha256:<digest>` (`kubectl set image`) and waits for each rollout; the web app first, the agent once it is
  ready. A workload already running that digest, or running neither image, is not touched. `scripts/rollout-restart.py`
  (moks-cms's copy) deleted; `scripts/tests/test_rollout_update.py` (15 tests) runs in job `check`;
  `changed-images.mjs`: the new script and `scripts/tests/` release nothing.
- **Checked.** Against the live cluster with a kubectl wrapper that passes `get` through and only prints `set`/`rollout`:
  with today's `:latest` digests nothing is touched (the pods already run them); with a new website digest only
  `jithendar-com` and `jithendar-com-worker` are set, the agent and the practice executor are not. The workflow's two
  steps run the same way locally (digests from ghcr.io match the pods' imageIDs). `kubectl auth can-i --as
  github-ci-restarter`: get, list, watch, patch deployments and list pods = yes. Server-side dry run of
  `set image … @sha256:` accepted. actionlint clean.

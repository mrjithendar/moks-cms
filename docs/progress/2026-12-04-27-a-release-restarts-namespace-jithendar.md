## A release restarts namespace jithendar (D-165, 2026-12-04)

- **Why.** The owner asked that a moks-cms image build restart every Deployment, StatefulSet and DaemonSet in namespace
  jithendar, found dynamically, instead of a person running jithendar.com's deploy with the right `restart` choice.
- **What changed.** New job `restart` in `ci-moks-cms.yml` after `publish`: SSH tunnel to the Contabo API
  (`.github/actions/contabo-k3s-api`, copied from jithendar.com), then `scripts/rollout-restart.py` lists the workloads,
  restarts the web app's first and the rest once those are ready, and waits for each. `scope` no longer outputs
  `restart`; the release summary no longer asks for a manual deploy. `scripts/rollout-restart.py` is in
  `scripts/changed-images.mjs`'s "neither" list.
- **Files.** `.github/workflows/ci-moks-cms.yml`, `.github/actions/contabo-k3s-api/action.yml`,
  `scripts/rollout-restart.py`, `scripts/changed-images.mjs`, `tests/changed-images.test.ts`, docs.
- **Manual steps.** Merge jithendar.com's pull request (it adds `kubernetes/86-ci-restarter.yaml`), then
  k8s-deployments' (moks-cms in `contabo-k3s/ci-access.yml`), then run k8s-deployments → Actions → Contabo k3s CI
  access. Until then job `restart` warns that `CONTABO_K3S_RESTART_TOKEN` is not set.

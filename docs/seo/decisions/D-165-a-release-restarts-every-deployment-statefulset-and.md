## D-165 A release restarts every Deployment, StatefulSet and DaemonSet in namespace jithendar (2026-12-04)

- **Why.** The owner asked that a moks-cms image build restart, in namespace jithendar, its Deployments, StatefulSets and
  DaemonSets, listed dynamically. Until now moks-cms told no site about a release (owner decision 2026-11-18), and a
  person ran jithendar.com's deploy and picked `restart: website` or `crews` from the last release's summary; from
  12-03 to 12-04 six deploys in a row said `website`, which left the SEO agent and its run pods on an old build for a
  day.
- **Decision.**
  - **Job `restart`** in `ci-moks-cms.yml`, after `publish` (so only once the new tags are public). It lists every
    Deployment, StatefulSet and DaemonSet in namespace `jithendar` from the cluster, not from a list in Git, restarts
    them and waits for each (`scripts/rollout-restart.py`, 5 minutes each). The ones whose containers run
    `ghcr.io/mrjithendar/moks-cms` restart first and must be ready before the rest restart: the web app applies the
    migrations the agent needs. Every release restarts everything, whichever images it built (the practice executor
    too). A paused Deployment, or an OnDelete StatefulSet or DaemonSet, is left alone with a warning.
  - **Access.** ServiceAccount `jithendar/github-ci-restarter` (jithendar.com `kubernetes/86-ci-restarter.yaml`): get,
    list, watch and patch Deployments, StatefulSets and DaemonSets, read pods, nothing else. Its token and the SSH
    tunnel secrets (`CONTABO_K3S_*`) are written into this repository by k8s-deployments → Contabo k3s CI access
    (`contabo-k3s/ci-access.yml`). Until they are, the job warns and stops; the release itself is unaffected.
  - **jithendar.com's deploy** restarts the same way after applying, and lost its `restart` input. The script is one
    file kept identical in both repositories; its tests are in jithendar.com.
- **Not in this decision.** `patch` cannot be narrowed to the restart annotation by RBAC, and no admission policy
  limits this token (ValidatingAdmissionPolicies took the Contabo API server down on 2026-12-01). moks-cms still applies
  no manifests: an image release does not change a site's configuration.
- **Superseded for moks-cms's release by D-167** (same day): a rolling update of the workloads that run its images, not
  a restart of the namespace. jithendar.com's deploy still restarts everything.

## D-167 A release is a rolling update of the workloads that run its images, not a restart of the namespace (2026-12-04)

- **Why.** The owner: "moks-cms should rolling update not restart". Under D-165 every release restarted all five
  workloads in namespace jithendar: the D-166 release (website only) also restarted the practice dispatcher and
  executor and the SEO agent, whose images had not changed. Each restart is a burst of new pods (KEDA scales the site on
  their boot CPU) and kills whatever the agent was running.
- **Decision.**
  - **Job `rollout`** (was `restart`) in `ci-moks-cms.yml`, after `publish`. It reads what `moks-cms:latest` and
    `moks-cms-runner:latest` are now, by digest, from ghcr.io, and runs `scripts/rollout-update.py`: list the
    Deployments, StatefulSets and DaemonSets in namespace `jithendar` from the cluster; set every container (init
    containers too) whose image is from one of those repositories to `<repository>@sha256:<digest>` with
    `kubectl set image`; wait for each (`rollout status`, 5 minutes). Changing the image is what rolls the pods, by the
    workload's own strategy (jithendar: maxSurge 1, maxUnavailable 0), and the Deployment's history now names the
    digest, so `kubectl rollout undo` goes back one release.
  - **Only what changed moves.** A workload running neither image (the practice executor) is not touched; neither is
    one whose live pods already run that digest (they pulled `:latest` after it was pushed, as after a jithendar.com
    deploy), so a website-only release leaves the SEO agent's pods alone.
  - **Both images, every time.** The job resolves both `:latest` tags whichever this release built: its concurrency
    group replaces a waiting job with a newer one, and the newer one must still bring the image the older was for.
    Resolving at run time also means a re-run never moves a workload back to an older digest.
  - **Order.** The web app's workloads first; the agent's only once those are ready (the web app applies the migrations
    the agent needs). If the web app is not ready, the agent is left as it is and the job fails; the old web pods keep
    serving (maxUnavailable 0).
  - **Access unchanged.** `jithendar/github-ci-restarter` already has get and patch on the three kinds and reads pods
    (`kubectl set image` is a patch; the pod check is a list). Checked with `kubectl auth can-i --as` and a server-side
    dry run of `set image` with a digest on 2026-12-04.
  - moks-cms's copy of `scripts/rollout-restart.py` is deleted; jithendar.com keeps its own for its deploy. The new
    script's tests are in `scripts/tests/` (standard library `unittest`, run by job `check`).
- **Not changed.** jithendar.com's deploy applies its manifests (`:latest`) and restarts every workload, as D-165 set.
  When it applies, the web app and the agent go back from `@sha256:…` to `:latest` (one more rolling update to the same
  image); the next release pins them again. The lab image has no workload (its pods are made per run).

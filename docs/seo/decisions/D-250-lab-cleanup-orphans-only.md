## D-250 Lab cleanup deletes only Jobs nobody waits for (2026-12-14)

- **Why.** D-247's startup cleanup deleted every lab Job older than the new process. seo-agent runs one replica with
  `maxSurge: 1`, so during a rolling update the old pod is still alive and waiting on its runs while the new pod
  deletes them. Runs that would have finished were lost.
- **Change.** Every lab Job (command and research) carries `seo-agent/lab-starter=<pod name>`, taken from `HOSTNAME`
  (the pod name: the Deployment sets no `hostname`). A value that is not a valid label value leaves the label off.
  `delete_leftovers()` now deletes:
  - Jobs this pod made before this process started (the container restarted in the same pod);
  - Jobs of another pod that is gone (GET on the pod is 404) or stopped (phase `Succeeded`/`Failed`, e.g. evicted);
    one GET per starter pod per pass;
  - Jobs with no starter label (made before this change) only when created before this process's start minus the
    longest lab run (`longest_run_s`: the larger activeDeadlineSeconds of a command run with emulators and a research
    run).
  A failed pod GET keeps that Job for the next pass; list and delete errors are logged, never raised.
- **Runs again.** `delete_leftovers_forever()` replaces the one-off startup task: it runs at startup and then every
  start time (`SEO_LAB_START_TIMEOUT_SECONDS`, which falls back to `SEO_LAB_JOB_TIMEOUT_SECONDS`), so Jobs left when
  the old pod finally exits are caught. No new setting.
- **RBAC.** None needed: the `flow-run-manager` Role in jithendar.com `kubernetes/flow-runs-10-access.yaml` already
  allows `get, list` on pods in namespace jithendar.
- **Limit.** Callbacks go through the `seo-agent` Service. While both pods are Ready, an old pod's run may still call
  back to the new pod, which answers 401 (D-247: logged, not retried). Keeping the Job alive helps only when the
  callback reaches the pod that started it. Fixed by D-252: callbacks go to the starter pod's IP.
- **Tests.** `test_lab_restart.py`: a running starter pod keeps its Jobs; a gone or stopped starter pod's Jobs are
  deleted; an unlabelled old Job is deleted and a recent one kept; pod-check, delete and list errors are survived;
  the cleanup repeats every start time; Jobs carry the starter label; the starter defaults to `HOSTNAME`.

## D-247 Lab runs across a seo-agent restart (2026-12-14)

- **Why.** A lab Job posts its result back with a per-run callback token that lives only in the memory of the
  seo-agent that started it. Every release rolls seo-agent, so the new pod answers the callback with 401 and the lab
  runner crashed with a raw `HTTPError` traceback (seen in `seo-lab-kan105-check-…`). The caller that waited for the
  result is gone too, so the result cannot be delivered anyway.
- **Change.** `lab_runner.py`: a 401/403/404 from the callback logs one JSON line (`lab_callback_unclaimed`: seo-agent
  restarted, nobody is waiting) and the runner exits with the run's own exit code. 5xx answers and connection errors
  are retried (4 tries, 3 s apart) because seo-agent may be mid-rollout. `LabManager.delete_leftovers()` runs once at
  startup: it deletes lab Jobs (`app.kubernetes.io/managed-by=seo-agent-manager` plus the `seo-agent/lab-job` label)
  created before this process started. Flow-run Jobs share the managed-by label but not the lab-job label, so they
  are never touched. Emulators are sidecars in the Job's pod and go with it; the lab code makes no Services.
- **One replica.** The cut-off is this process's start time, so a second replica's Jobs would be safe, but seo-agent
  runs one replica (`maxSurge: 1`). During the rollout overlap the new pod deletes the old pod's running lab Jobs;
  their callbacks could reach the new pod through the Service and fail anyway.
- **Tests.** `test_lab_restart.py`: 401/403/404 not retried and logged; 5xx and connection errors retried; the runner
  returns the run's exit code; startup deletes only older lab Jobs and never fails the agent.

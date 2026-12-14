## D-260 Lab: the flow's timeout and the longest run include the pool wake (KAN-98, 2026-12-14)

- **Why.** A run that needs a pool emulator waits up to `SEO_LAB_POOL_WAKE_SECONDS` for it before its Job is made,
  and when a primary with a fallback (D-251: redpanda → kafka, opensearch → elasticsearch) does not wake, up to the
  same again for the fallback. The live check took 360 s. The flow's HTTP timeout for `POST /internal/lab/run` left
  that wait out, so a flow could give up on a run that was still going.
- **Change.** `app/execution/lab.py` `pool_wait_s(pool, wake_s)`: 0 with no pool emulator (or no wake time), the
  wake time once, twice when any of the run's pool emulators is in `FALLBACKS`.
  - The flow (`app/flows/lab_verify.py`) computes it per run: the pool emulators the command needs
    (`pool_for(command, SEO_LAB_POOL_EMULATORS)`, sandbox runs only), so the timeout is now
    `pool wait + start × (1 + failover layers) + start + SEO_LAB_JOB_TIMEOUT_SECONDS + 20`.
  - `LabManager.longest_run_s` (the cutoff for unlabelled leftover Jobs) adds the worst case over every enabled pool
    emulator.
  No new settings or numbers: everything comes from the existing wake time and `FALLBACKS`.
- **Tests.** `test_lab_pool_wait.py`: the wait with no pool, one wake, a fallback; the longest run; the flow timeout
  for a run with no pool, keycloak, redpanda, and a k3s-ro run.

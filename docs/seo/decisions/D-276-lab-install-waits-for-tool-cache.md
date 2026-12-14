## D-276 Lab installs wait for the tool cache to answer first (2026-12-14)

- **Context.** Sandbox lab runs sometimes failed in the install phase with pip's "Could not find a version that
  satisfies the requirement X==Y (from versions: none)" (seen for contourpy, annotated-doc, cloudpickle) and passed on
  retry. The tool cache (`lab-tool-cache`, one pod, strategy Recreate, an RWO volume) is recreated on every release and
  restart. While the old pod is gone and the new one is not ready, the mirror at `LAB_TOOL_CACHE_URL` does not answer,
  and pip, after its own retries, reports "versions: none". One cloudpickle failure lines up with a cache ReplicaSet
  created at 08:48:18Z.
- **Decision.** In the lab pod, `run_sandbox` waits for the cache before anything installs and before the command
  runs (its own pip, npm and brew use the mirror too): `wait_for_cache` asks `GET <cache>/healthz` (the cache's
  readiness probe path) every second, as the agent's wake does (D-237). The wait has no time of its own: it is part of
  the install time (`LAB_INSTALL_TIMEOUT_SECONDS`, D-254/D-273) and uses it up. If the cache does not answer within it,
  the run fails with "the tool cache at <url> did not answer for N s (last: …); nothing could be installed", and the
  command does not run.
- **Logging (D-274).** A `lab_install_wait` line when the first check fails ("lab_install waiting for the tool cache
  at …", with the reason), and one when the wait ends, with `seconds` waited and `ready`; a `lab.tool_cache_wait` step
  in the run's trace. A cache that answers at once logs nothing.
- **Retries.** Python sets were installed once, without the `LAB_INSTALL_ATTEMPTS` loop that cache tools and brew
  have. They now use it, `LAB_INSTALL_WAIT_SECONDS` apart, but only when pip's output says the mirror did not answer
  ("from versions: none", a refused, reset or timed-out connection, "no healthy upstream", 503). A locked set's pins
  are all in the mirror, so "versions: none" there means no answer, not no release. Other failures (a hash mismatch)
  are not tried again.
- **Not changed.** The cache's Deployment (one replica with an RWO volume cannot roll); no new setting.

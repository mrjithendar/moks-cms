## Lab: cleanup deletes only Jobs nobody waits for (D-250, 2026-12-14)

- `seo-agent/app/execution/lab.py`: lab Jobs carry `seo-agent/lab-starter` (the pod name from `HOSTNAME`);
  `delete_leftovers()` deletes a Job only when its starter pod is gone or stopped, or it is this pod's from before a
  container restart; unlabelled Jobs only past the longest lab run. `delete_leftovers_forever()` repeats it every
  start time.
- `seo-agent/app/execution/kube.py`: `get_pod()` (None on 404).
- `seo-agent/app/main.py`: starts the repeating cleanup instead of the one-off.
- Tests: `test_lab_restart.py`.

## Lab: pod failover (D-233, KAN-99, 2026-12-14)

- `seo-agent/app/execution/lab.py`: `LabManager.run` tries the `SEO_LAB_FAILOVER` layers (node, arch, digest) when a pod
  does not start; `build_lab_job` `avoid_nodes`/`avoid_arch`/`image`, `LAB_NODE_NAME`; `_pod_start` tells unschedulable
  and image pull failures apart.
- `seo-agent/app/lab_runner.py`: reports node and CPU type. `seo-agent/app/config.py`: `lab_failover`.
- `seo-agent/app/flows/lab_verify.py`: warning for a failover to the other CPU type or the previous image; wait per layer.
- Tests: `seo-agent/tests/test_drafting_and_lab.py`.

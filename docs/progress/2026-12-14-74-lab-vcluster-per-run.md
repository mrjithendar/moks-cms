## Lab: a throwaway vCluster per run in moks-lab (D-302, KAN-130, 2026-12-14)

- `seo-agent/app/execution/lab_vcluster.py` (new): `run_cluster`, template load/render, start (wait, early stops),
  delete; `execution/kube.py`: `create_object`, `get_object`, `list_objects`, `delete_object`.
- `seo-agent/app/execution/lab.py`: `cluster="vcluster"` / `lab:cluster=vcluster`, `VerifiableBlock.cluster`, forced
  large size, `LabManager._run_cluster` in the run slot, `LAB_KUBECONFIG` on the Job, leftover sweep of clusters.
- `seo-agent/app/lab_runner.py`: `use_kubeconfig` (0600 file, `KUBECONFIG`). `lab_limits.needs_outside(has_cluster=)`.
- `seo-agent/app/flows/lab_verify.py`: sends `cluster`, waits for it, sessions and the negative control, writer note.
- `seo-agent/app/config.py`, `main.py`, `lab_settings.py`, `tools/__init__.py`, `docs/settings/seo-agent.md`.
- `.github/lab-emulator-images.txt`: vcluster-oss 0.38.0, kubernetes v1.36.6, coredns 1.14.2, alpine 3.20.
- Tests: `seo-agent/tests/test_lab_vcluster.py`; related lab tests pass (uv). Full suites left to CI.
- Manual steps: jithendar.com PR (namespace, RBAC, quota, template, network), then k8s-deployments `ci-access.yml`
  lists `kubernetes/flow-runs-20-moks-lab.yaml` and "Contabo k3s CI access" runs once.

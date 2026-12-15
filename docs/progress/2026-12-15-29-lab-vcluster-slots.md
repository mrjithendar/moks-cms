## Lab: one slot namespace per vCluster (D-325, KAN-130, 2026-12-15)

- `seo-agent/app/execution/lab_vcluster.py`: `parse_namespaces`, `slot_in_use`, the template's namespace in the
  kubeconfig server replaced by the slot.
- `seo-agent/app/execution/lab.py`: `LabManager(vcluster_namespaces=)`, `_take_vcluster_slot` (lock, held set, wait
  within the start time), the run's cluster in its slot, leftover sweep over every slot.
- `seo-agent/app/config.py` (`SEO_LAB_VCLUSTER_NAMESPACES`, falls back to `SEO_LAB_VCLUSTER_NAMESPACE`), `main.py`,
  `lab_settings.py`, `flows/lab_verify.py`, `docs/settings/seo-agent.md`.
- Tests: `seo-agent/tests/test_lab_vcluster.py` (two runs at once in two slots, busy slots skipped, no free slot);
  related lab tests pass (uv), ruff, mypy.
- Manifests: jithendar.com (four namespaces, setting, sandbox egress), then k8s-deployments "Contabo k3s CI access".

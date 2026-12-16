# Retired (D-405, 2026-12-16)

This standalone runner was merged in Phase 17 (moks-cms #733) under the old plan and was never installed on
`linux-lab`. The owner's new plan (Jira KAN-188) runs Lab work as Kubernetes Jobs on `linux-lab`, joined to the K3s
cluster as a dedicated tainted worker. The code stays for reference (its probes inform Phase 19) and is removed only
after parity and the owner's explicit approval (Phase 25). See `docs/seo/decisions/D-405-lab-on-k3s-dedicated-worker.md`.

## Disposition of each component (KAN-202, D-407, 2026-12-16)

| Component | Disposition | Where it lives now |
| --- | --- | --- |
| `moks_lab_runner/probes.py` (CLI, GUI and tool probes, host facts) | Reused and made functional | `seo-agent/app/execution/lab_probes.py`, in the Lab image and the GUI image (`seo-agent/lab/gui`): working, missing, broken, timeout and mismatch; a real virtual display and real browser launches; isolation checks |
| Bounded execution (fixed argv, no shell, timeout, minimal environment) | Reused | `lab_probes.run` and `lab_recipe_runner.run_bounded` (process group killed on a timeout, output capped) |
| Health reporting (`preflight`, heartbeat capabilities) | Replaced | One JSON report per Job (`python3 -m app.execution.lab_probes`); Kubernetes reports node and Pod health; no heartbeat |
| Cleanup | Replaced | `lab_recipe_runner` always removes the workspace, browser profiles and the display; a failed cleanup marks the session quarantined |
| `cli.py` `serve` (polling loop), `register`, `pause`, `resume`, `unregister` | Retired, not run anywhere | The Lab Manager creates Kubernetes Jobs (D-405); no poller, no daemon |
| `client.py` (registration and heartbeat HTTP client), `config.py` | Retired | The Job's callback (`LAB_CALLBACK_URL`) and the Job spec |
| `tests/test_runner.py` | Kept, still run by CI until removal; the probe tests were ported | `seo-agent/tests/test_lab_probes.py` |

Nothing here is installed or started. Removing this folder still needs parity and the owner's approval (Phase 25).

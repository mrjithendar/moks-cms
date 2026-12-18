## Lab page says the Lab pods are retired (D-444, 2026-12-18)

The owner asked that nothing of the retired Lab pods comes back when the code runs. jithendar.com#127 removes the Lab
Job templates, the Lab pods' NetworkPolicies and the read-only account `seo-lab-k3s-ro`, so the agent's Lab Manager is
no longer configured. This change makes the admin Lab page say so plainly instead of reporting a failed read.

### What changed

- `seo-agent/app/execution/lab_status.py`: with no Lab Manager and no Kubernetes client the target's state is `off`,
  with no error and no node read (it was `unknown`, "no Kubernetes access"). The gauge stays -1.
- `src/lib/seo-agent/client.ts`: `off` added to the target states.
- `src/app/admin/settings/sections/lab-status.tsx`: an `Off` pill and "No Lab pods run in the cluster: they were
  retired on 2026-12-18 (D-444) …".
- `src/app/admin/settings/sections/lab.tsx`: the not-configured banner and the targets line say the Lab pods are
  retired and the Ubuntu desktop on worker-4 is the Lab.
- `src/lib/user-guide.ts`: the Lab settings entry says the same.
- Tests: `seo-agent/tests/test_lab_status.py`, `tests/lab-status.test.tsx`, `tests/lab-settings.test.tsx`.
- Kept for KAN-255 (the tool cache and emulators moving to `ubuntu-desktop`): the lab image, `app/tool_cache.py`,
  `app/execution/lab_tools.py`, `app/data/lab_tools.toml`, the emulator definitions and their image workflows. The
  site's `page-cache` uses a mirrored `lab-emulators` image, so `mirror-lab-emulators.yml` stays too.
- No migration, setting, route or dependency.

### Commands and results

- `python3 -m py_compile` on the changed Python files passed. The project's dependencies were not installed here, so
  ruff, mypy, pytest, lint, typecheck and vitest run in CI on the pull request.

### Manual steps

- None for this change. The cluster clean-up after jithendar.com#127 is in that repository's `kubernetes/README.md`.

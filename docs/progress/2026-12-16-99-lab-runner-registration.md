## The Linux Lab runner can register and report its state (D-404, KAN-190, 2026-12-16)

- New: `moks-lab-runner`, a small program for the `linux-lab` VPS. It checks its host, registers once with an admin's
  enrolment key, then reports every minute which tools it really has (Python, Node, git, rootless Podman, Xvfb,
  Chromium, Firefox) and whether it is paused. It runs no jobs yet; that comes in Phase 18.
- New API key scope "lab:runner-enroll" (admins only) on Admin → API keys. The runner's own credential is stored only
  as a hash and is never shown.
- Only one runner can be registered. Migration 0118 adds table `lab_runner`.

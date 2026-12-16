## Lab recipes, isolated Playwright and Claude Code, capability probes in the Lab images (D-407, KAN-194, KAN-202, 2026-12-16)

- Lab automation now has approved recipes: reviewed TOML files with typed inputs and a closed list of steps (a fixed
  command, Playwright actions, Claude Code). No shell lines, no AI-written recipes, no internal addresses.
- A recipe that needs a headed display, a browser or Claude Code is refused when the worker cannot give it, never run
  headless or without the step. Approved, pinned tools that are missing are installed and probed again; anything not
  approved pauses the run for the owner.
- Every run gets a fresh workspace, HOME and browser profile, a clean environment, time and output limits and a
  cleanup that always runs; a failed cleanup quarantines the session. Claude Code runs inside the Job through the
  in-cluster LiteLLM only, and its work is checked by the Lab's own test run.
- The retired runner's probes now live in both Lab images and tell missing, broken, slow and wrong-version tools apart.
  A new GUI image (Playwright, Chromium, Firefox, Xvfb, Claude Code, all pinned) is built and smoke-tested in CI; it is
  not published or used by the Lab Manager until Phase 20. No migration, no setting changed, nothing deployed.

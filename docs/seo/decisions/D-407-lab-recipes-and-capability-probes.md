## D-407 Lab work runs as approved recipes, with isolated Playwright and Claude Code and capability probes in the Lab images (KAN-194, KAN-202, 2026-12-16)

- **Why.** Phase 21 (KAN-194) asks for on-demand automation on `linux-lab` that never touches the owner's GNOME
  session, browser profiles or credentials, and only runs what was approved. Phase 17.1 (KAN-202) asks to keep the
  retired runner's capability probes, bounded execution, health reporting and cleanup inside the Kubernetes Lab image,
  without a second daemon. Until now Lab work was a free shell line per run (`lab_runner.py`, still used by draft
  verification), routing was spread across fence attributes, and nothing told a missing tool from a broken one.
- **Decision.**
  1. **Recipes.** Lab automation runs as recipes: TOML files in `seo-agent/app/data/lab_recipes/` (schema
     `moks.lab.recipe/1`), reviewed like code and identified by id, version and a sha256 digest of their content.
     A recipe declares typed inputs (string with a pattern, int with a range, enum, https URL, bool), required tools,
     browsers, display (`none`, `headless`, `headed`), network and permissions, limits (time, output, screenshots,
     Claude budget), steps, expected outcomes, cleanup and evidence. Steps come from a closed list: `run` (a fixed
     argument list whose first word is a declared tool, never a shell, privilege, remote-shell, runtime or `kubectl`
     command, never an inline-code flag such as `python3 -c`), `browser` (Playwright actions from a closed list) and
     `claude_code`. Inputs fill whole arguments after validation; URLs to internal or private addresses are refused.
     A recipe marked as AI-written is refused: AI may draft one, a person reviews and commits it.
  2. **No silent downgrade.** `lab_recipes.plan()` checks a recipe against the probe report before anything runs. A
     headed recipe without a working virtual display, a browser recipe whose browser does not start, or a Claude
     recipe without the CLI is `refused` with the reason; it is never run headless, with another browser or without
     the step. A tool on the approved, pinned list that is missing is installed from the tool cache (sha256 checked)
     and probed again; a tool or permission that is not approved pauses the run (`paused`, `notify`) for the owner.
  3. **Isolation.** Each run gets a fresh 0700 workspace with its own HOME and TMPDIR; every step gets an environment
     built from nothing (no inherited display, session bus, SSH agent, kubeconfig, token or key), its own process group
     (killed whole on a timeout) and an output cap. Each browser step gets a new, empty profile inside the workspace,
     removed afterwards; downloads are refused, no permission is granted (no clipboard), requests to internal and
     private addresses are aborted, the Lab proxy and US English are kept, screenshots are capped. A headed recipe
     starts its own Xvfb (no TCP listener) and stops it; the owner's display is outside Kubernetes and never reachable.
  4. **Claude Code inside the Job.** The `claude_code` step runs the pinned CLI (`lab_tools.toml`, sha256) with
     `--bare`, no settings, MCP servers, plugins, hooks or slash commands, permission mode `dontAsk`, only the recipe's
     file tools and one declared Bash prefix, web tools denied, a budget, no session kept, in the scoped workspace and
     HOME. It reaches models only through the in-cluster LiteLLM service (`LAB_LLM_BASE_URL` must be a `*.svc` name)
     with a Lab key (`LAB_LLM_KEY`); an Anthropic console URL, a personal login or any credential variable in the Pod
     stops the step before it starts. Claude's own report is kept as a claim; a later `run` step must check its work
     (a recipe without one is refused at load), and that observation is the evidence.
  5. **Capability probes (KAN-202).** `seo-agent/app/execution/lab_probes.py` ports the retired runner's probes and
     makes them functional: `working`, `missing`, `broken`, `timeout`, `mismatch` (pinned version differs); a real
     private virtual display; a real headless launch of Chromium and Firefox; Claude Code and Playwright against their
     pins; isolation checks (no service account token, runtime socket, root, inherited display, credential variable or
     personal home). Fixed argument lists, minimal environment, per-probe timeout, a total budget, capped output. One
     JSON report (`moks.lab.probes/1`) per call, then exit: no poller, listener, heartbeat or registration.
  6. **Images and pins.** The CLI Lab image (`Dockerfile.lab`) ships the probes, recipes and runner. A new GUI image
     (`seo-agent/lab/gui/Dockerfile`) is Microsoft's Playwright image pinned by digest (the same release as the
     browser pool), Playwright from a committed lock (`npm ci --ignore-scripts`, sha512 per package), Claude Code
     sha256-checked from the tool list, run as uid 1001. Browser and GUI recipes ask for `moks.io/gui=true`; CLI and
     Claude recipes for the Lab worker only (`Recipe.node_requirements()`); Phase 20 applies them.
  7. **Evidence.** The runner prints one `moks.lab.recipe-evidence/1` document: recipe id, version and digest, image
     commit, plan, probe digest, per step its status, exit code, duration and output sha256, artifact sha256s, cleanup
     problems and the session state. A failed cleanup marks the session `quarantined` (exit bit 8) so the Pod is
     discarded. It is unsigned; signing and server-side validation are Phase 22 (KAN-195).
  8. **Not in scope here.** Wiring recipes into the Lab Manager's Job creation and routing (Phase 20, KAN-193), the
     delivery of `LAB_LLM_KEY` without a Secret (Phase 18, KAN-191), publishing the GUI image, personal Claude Code
     and GNOME via Ansible (k8s-deployments), and a restricted helper for native GNOME applications (not needed by
     any recipe yet). Draft verification keeps its shell-line sandbox for now.
- **Disposition of the retired runner (KAN-202).** Probes: reused (`lab_probes.py`). Bounded execution: reused
  (`lab_probes.run`, `lab_recipe_runner.run_bounded`). Health reporting: replaced by the probe report and Kubernetes
  status. Cleanup: replaced by the recipe runner's cleanup and quarantine. `serve` loop, registration, pause, resume,
  client and config: retired, never run. Tests: probe tests ported to `seo-agent/tests/test_lab_probes.py`; the
  runner's own tests still run in CI until the folder is removed (Phase 25, owner's approval). Recorded in
  `lab-runner/RETIRED.md`.
- **What changed.** `seo-agent/app/execution/lab_probes.py`, `lab_recipes.py`, `lab_recipe_runner.py` (new);
  `seo-agent/app/data/lab_recipes/` (four recipes: `cli-tool-version`, `browser-screenshot`, `browser-headed-check`,
  `claude-code-sample`); `seo-agent/lab/gui/` (Dockerfile, package lock, `browser-steps.mjs`); `Dockerfile.lab`
  (copies the three modules and the recipes); `.github/workflows/lab-gui-image.yml` (new, build and smoke only);
  `ci-moks-cms.yml` (probes and a recipe in the Lab image); tests `test_lab_probes.py`, `test_lab_recipes.py`.
  No migration, no setting, no deployed object.
- **Rollback.** Revert the pull request. Nothing calls the recipe runner yet, the GUI image is not pushed, and the
  Lab image only gains files; the probes can be disabled by not calling them. History and data are untouched.

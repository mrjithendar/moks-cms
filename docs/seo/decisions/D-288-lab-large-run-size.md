## D-288 Lab: a large run size of 2 CPU / 2 GiB (KAN-130, 2026-12-14)

- **Why.** Owner decision 2026-12-14 (KAN-130): a lab run or block may ask for a `large` size of 2 CPU / 2 GiB. The
  default stays the sandbox template's resources (1 CPU / 512Mi limits, 100m / 128Mi requests, D-273). Large runs
  count against the existing run slot limit. The vCluster per run (the second half of KAN-130) requires this size.
- **How a run asks.** The fence attribute `size="large"` on a `verify="sandbox"` block, or `lab:size=large` anywhere
  in the command (a shell comment is fine), the same tag style as `lab:emulators=` (D-279). `POST /internal/lab/run`
  takes `size: "default" | "large"`; the flow sends the block's size, and `capture_output` commands carrying the tag
  get it too. Only sandbox runs have a size; `k3s-ro` and research runs ignore it. The attribute is removed from the
  article like `verify`, `capture` and `emulators`.
- **What changes in the pod.** `build_lab_job(..., limits=...)` replaces the lab container's `resources.limits` with
  `SEO_LAB_LARGE_CPU` / `SEO_LAB_LARGE_MEMORY` (seo-agent settings, code defaults exactly the owner's `2` and `2Gi`).
  Requests are the template's and are not changed: the owner named limits only. `/tmp` and the other volumes stay.
- **Run slots.** The only lab-wide run slot limit is `SEO_LAB_EMULATOR_MAX_RUNS` (4 live, D-245), the semaphore a
  run with emulator sidecars takes. A large run takes one of those slots too (one slot, with or without emulators),
  waits for it up to the start timeout like an emulator run, and does not start after that ("every emulator slot
  was busy … needed the large size"). The flow's HTTP timeout adds that wait. Settings → Lab names the row "Runs with
  emulators or the large size at once" and shows the two new settings.
- **Writer.** The writer's lab note says a run gets 1 CPU / 512 MiB by default and how to ask for the large size,
  with the values in effect, and to ask only when the block needs it.
- **Results.** A large run's result carries `size: "large"`, and its `lab_run_started` log line and the run's
  "given" list say so.

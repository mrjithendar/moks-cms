## D-273 Lab installs get their own time setting, SEO_LAB_INSTALL_TIMEOUT_SECONDS (2026-12-14)

- **Context.** D-254 gave installs from the tool cache (Python sets, npm tools, providers, brew) their own time, equal
  to the pod start time (`SEO_LAB_START_TIMEOUT_SECONDS`, 180 s). The `sentence-transformers` set (D-270: 1.4 GB
  installed, about 35,500 files) took 189 s live on the sandbox's 0.5 CPU and failed; `torch` took about 147 s.
- **Decision (owner, 2026-12-14: "A + B").** A new setting, `SEO_LAB_INSTALL_TIMEOUT_SECONDS` (unset or 0 = the start
  time, as before), set to 300 in jithendar.com. And the sandbox pod's CPU limit goes from 500m to 1 (request stays
  100m), set in jithendar.com's `seo-agent-lab-jobs` template.
- **Where it counts.** `LabManager.install_timeout_s` (the Job's deadline and `LAB_INSTALL_TIMEOUT_SECONDS` in the pod),
  `longest_run_s` (leftover clean-up), and the flow's HTTP timeout to the lab (`lab_verify._call_lab_manager`). The Lab
  settings screen's "Install time" row now shows the key.
- **Cost.** A run that installs something large may take up to 2 minutes longer before its command starts, and the
  longest possible lab run grows by 120 s. Runs that install nothing are unchanged.

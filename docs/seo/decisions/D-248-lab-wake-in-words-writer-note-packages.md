## D-248 Lab: a service that does not wake is named in the flag; the writer is told about Python sets and the pool (KAN-105, 2026-12-14)

- **Why.** Review of the lab plan against what is live (KAN-90 steps 5–9, KAN-105). Three gaps needed no owner decision:
  a tool cache or pool emulator that did not start in its wake time showed only as a log line and a generic failure;
  the dashboard could not tell a cold start from a warm one; and the writer's lab note (`lab_tag_note()`) did not list
  the Python sets and npm tools a run installs from the cache (D-235, D-244) or the shared-pool emulators (D-238), which
  the plan's "writer note" item asks for.
- **Wake in words.** When `SEO_LAB_TOOL_CACHE_WAKE_SECONDS` runs out, the result carries `wake_errors` ("the lab tool
  cache did not start within N s"), and the "Not verified: the lab has no X" flag names it. A pool Deployment that
  does not get a Ready pod within `SEO_LAB_POOL_WAKE_SECONDS` is added to `emulator_errors`, so the existing
  "Not verified: the emulator it needs is not available" warning names it, never an error.
- **Cold starts.** `seo_lab_service_wake_seconds{outcome}` is `warm` when the service answered at the first look,
  `ready` when it had to start (a cold start), `timeout` as before.
- **Writer note.** With the tool cache on, the note adds the modules of every Python set in `lab/python-sets.toml` and
  the commands of the sets and of `lab/npm/npm-tools.toml`. With `SEO_LAB_POOL_EMULATORS` set, it names the pool
  emulators. The agent image now copies those two lists (`seo-agent/Dockerfile`).
- **Not changed (owner).** The tool cache's idle time (`cooldownPeriod` SET-ME in jithendar.com
  `seo-agent-45-lab-tool-cache.yaml`) and `SEO_LAB_TOOL_CACHE_WAKE_SECONDS`: until both are set the cache stays at one
  pod and KAN-105 stays open.

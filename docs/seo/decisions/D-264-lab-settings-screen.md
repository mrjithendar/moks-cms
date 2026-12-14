## D-264 Settings → AI & SEO → Lab: what the lab can run, read-only (KAN-108, 2026-12-14)

- **Why.** Every lab setting is an environment variable or a file in Git, and no page showed what the lab can do. The
  owner approved a read-only screen first (2026-12-14): values stay in Git, and the page says where each is set.
- **Agent.** `GET /internal/lab/settings` (agent token only; the lab run token is refused), built by
  `seo-agent/app/lab_settings.py`:
  - tools from `app/data/lab_tools.toml` (version, image or cache, fallbacks and compat, commands provided), the
    Python sets (`lab/python-sets.toml`) and npm tools (`lab/npm/`, version from each `package.json`);
  - the tool cache's `GET /manifest` (D-236), which now also lists the mirrors it serves and the files it skips now
    (the R2 copy of the manifest is unchanged). A cache at zero replicas is reported as not answering; this call
    never wakes it;
  - the shared pool (with its fallbacks and the runs waiting per service, from the lab's demand) and the sidecar
    emulators, each on or off;
  - the settings in effect after the agent's clamps: job, start and install time, install attempts, cache and pool
    wake, failover, Job TTL, per-draft limits, emulator limits, BuildKit, research mode, the longest run. Each says
    whether the deployment sets the key (ConfigMap `seo-agent-config`) or the code's default applies; worked-out
    values (install time, BuildKit on, research mode on, longest run) say what they come from.
- **Image.** `seo-agent/Dockerfile` copies all of `lab/npm/` (1.3 MB) instead of `npm-tools.toml` only, for the
  versions.
- **Admin.** Section `lab` of AI & SEO, heading AI configuration, SEO agent only (`src/app/admin/settings/sections/lab.tsx`).
  Nothing on it can be edited. User guide entry `lab-settings`.
- **Cluster.** jithendar.com #94: the cache's NetworkPolicy admits `app=seo-agent` on 8080, and the agent may reach
  `app=lab-tool-cache` on 8080.
- **Not done.** Recent lab runs: the lab counters are in the flow-run pods, not the agent, and there is no cheap run
  record to list; left out.

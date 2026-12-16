## D-395 Editorial emergency control: Normal, Drain, Stop and Human approval only, with a queue to cancel work (KAN-162, 2026-12-16)

- **Why.** Requirement 20 of the enterprise hardening epic (KAN-158). The only emergency switch was the publishing
  pause (D-148, D-184): it held automatic publishing and, optionally, automatic writing and images, but flow runs
  already queued or running went on, a manual, scheduled or MCP kickoff still started new ones, and there was no way
  to force a person's approval without editing the publishing policy (which then had to be restored by hand).
- **Decision.** One mode for the whole automation, stored in the editorial settings document (`setting`
  `editorial_automation`) as `mode`, `modeVersion`, `modeChangedAt`, `modeChangedBy` and `modeReason`. Additive JSON
  fields with defaults (Normal, version 0): no migration (0118 was reserved and is not used).
  - **Normal**: as configured.
  - **Drain**: the SEO agent refuses every new root run (manual, schedule or MCP: 409 naming Editorial → Calendar
    → Emergency control) and the execution manager holds queued root runs; runs already going finish, and a run they
    start (a child) still starts so they can finish. A retry attempt of a run that was already going is dispatched.
    On the web side the automation acts as under a pause with "also stop writing and images": nothing is scheduled
    or published automatically and no automatic draft or image job starts.
  - **Stop**: as Drain, children included, and a running flow run ends at its next stage boundary (`SeoFlow.step`):
    it is recorded `cancelled` with the reason, and its draft is marked failed with "regenerate once it is back to
    Normal". A step already running is not interrupted (no half-written step).
  - **Human approval only**: runs go on; the automation reads `requireApproval: true` and policy `auto` as `approval`,
    so nothing is scheduled by itself and a post the automation scheduled earlier is checked again at its time and
    held until a person approves it.
  - The stored settings are never rewritten by the mode (`effectiveEditorialSettings` applies it on read in
    `getEditorialSettings`; the settings forms, the settings API and MCP read `getStoredEditorialSettings`), so
    Normal brings back exactly what was configured, and a settings save keeps the mode as it is.
- **Changing it.** `setMode(mode, expectedVersion, reason, actor)` under the settings advisory lock (KAN-184):
  compare-and-set on `modeVersion` (two admins at once: the first wins, the second gets 409 with the current mode and
  nothing is written), the version raised by one, and the `editorial.mode` audit entry {from, to, reason, version}
  in the same transaction. `POST /api/admin/editorial/mode` (admins only, same-origin, rate-limited); `GET` reads it.
- **Agent.** `GET /flow-switches` (internal) now also returns `mode` and `modeChangedAt`; `FlowSwitches` caches it
  for 30 s like the disabled flows. When the web app cannot be reached the last answer stands, so a Stop is not lifted
  by an outage (an agent that never got an answer starts at Normal).
- **Where it shows.** Editorial → Calendar gains an "Emergency control" panel (closed by default, `#emergency-control`,
  no new menu item or tab): the mode as radio choices with a confirmation and an optional reason, and "Queued and
  running work" (the newest 25 queued, running or retrying flow runs, each with Cancel through the existing
  `POST /api/admin/crewai/runs/{id}` cancel; the Runs page lists the rest). Needs Attention puts a mode other than
  Normal first.
- **Observability.** `seo_editorial_mode{mode}` (1 for the current mode) and
  `seo_editorial_mode_changed_timestamp_seconds` on the agent; alert `EditorialEmergencyModeNotNormal` when the mode
  has not been Normal for more than 24 hours (docs/seo/prometheus-alerts.yml; the cluster's copy is an owner step).
- **Known limits.** The agent learns of a change within 30 s. A Stop cancels at the next step, so a long step (a
  crew's writing) finishes first. Work outside the SEO agent's flows (the web app's own jobs) follows the pause rules.
- **Rollback.** Revert the change. Stored documents keep the extra fields, which older code ignores; set the mode back
  to Normal first if it is not, since older code does not read it.

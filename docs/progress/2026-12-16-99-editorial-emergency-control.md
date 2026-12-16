## Editorial emergency control: Normal, Drain, Stop, Human approval only and a cancellable queue (D-395, KAN-162, 2026-12-16)

- Editorial → Calendar → Emergency control (a panel, admins only): one mode for all automation, chosen with a
  confirmation and an optional reason; below it the queued and running flow runs, each with Cancel.
- Drain: the SEO agent refuses new root runs and holds queued ones; running runs finish. Stop: also refuses child runs
  and cancels running runs at their next step. Human approval only: every post needs a person's approval and Schedule.
- Stored with a version in the editorial settings document (no migration); compare-and-set under the settings lock,
  audited (`editorial.mode`) in the same transaction. The stored settings are never rewritten by the mode.
- Metrics `seo_editorial_mode{mode}`, `seo_editorial_mode_changed_timestamp_seconds`; alert
  `EditorialEmergencyModeNotNormal` after 24 hours.
- Tests: `tests/editorial-emergency-mode.test.ts`, `seo-agent/tests/test_emergency_mode.py`.

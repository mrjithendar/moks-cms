## D-435 Every KAN-188 switch, limit and credential the web app reads can be set in Admin settings (KAN-188, 2026-12-17)

- **Why.** The owner asked to turn the KAN-188 features on and to make every setting configurable from Admin settings.
  Most KAN-188 switches (Lab drafts, learning, evidence reuse, cost forecasts, model trials, distribution, indexing,
  SEO intelligence pauses, the timeline's stage details) and their limits and credentials were read from the
  deployment only, so changing one meant editing the Kubernetes manifest.
- **Decision.**
  1. **Runtime settings.** New groups in `src/lib/runtime-settings.ts`, each a section of Admin settings:
     AI & SEO → Lab switches, Lab learning and cost limits, Experiment code publishing, SEO intelligence pauses,
     Indexing submissions; Integrations → Distribution channels and Distribution delivery (under LinkedIn),
     Bing Webmaster, GitHub (Lab experiment code), Alertmanager; System & operations → Editorial timeline. Every
     switch is a select with On, Off and "Deployment default", so the admin can turn a feature either way. Secrets
     are sealed like every other runtime secret and live in Integrations only (the existing rule).
  2. **Readers.** `src/lib/runtime-env.ts` `runtimeEnv(env?)`: the env a caller passes (tests, agent callbacks) as
     given, otherwise `effectiveEnv()` (an admin-saved value over the deployment's, cached, never throwing). The
     readers of those settings call it instead of `process.env`.
  3. **SLO targets and alert thresholds** are shown read-only in System & operations → Agent SLOs and alert
     thresholds, from `docs/slo/agent-slos.yml` and `docs/slo/eval-thresholds.json` (now copied into the image).
     They stay in Git because they become the cluster's Prometheus rules and the CI evaluation gate
     (`npm run slo:rules`); applying rules to the cluster needs the owner's yes.
  4. **Left in the deployment, shown where they already were:** `LAB_CLOUD_CREDENTIALS` and
     `LAB_CLOUD_PROVISIONING` (real AWS access, with the D-415 kill switch in Lab), `LAB_TF_STATE_BUCKET`, the
     cloud broker's files, `LINEAGE_EXPORT_ENABLED` (read once at pod start with the span filter) and the retired
     `LAB_RUNNER_API_ENABLED` (D-405).
- **Not changed.** Defaults, the approvals every feature still needs (drafts, rollouts, deliveries, publication),
  and the attention and AI-GEO thresholds and branding, which were already admin settings (D-431 and earlier).
- **Rollback.** Clear a value (Deployment default) or revert the pull request; no migration.

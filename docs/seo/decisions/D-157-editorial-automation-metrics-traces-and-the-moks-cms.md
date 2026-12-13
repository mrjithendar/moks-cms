## D-157 Editorial automation metrics, traces and the "MOKS-CMS – Editorial AI Automation" dashboard (2026-12-04)

- **Why.** The brief asks for Prometheus metrics, tracing and a Grafana dashboard named *MOKS-CMS – Editorial AI
  Automation*. Until now the automation could be followed only in the admin pages and logs.
- **Decision.**
  - **Counters** where the work happens, with fixed label sets (states, endpoints, kinds; anything else becomes
    `other`):
    - in the web app: state changes in `moveTo`, the editorial tick, the publishing check holding a post, pipeline
      images (requested, then inserted or failed), X requests by endpoint and outcome (discovery and the capability
      check), and measured outcome windows;
    - in the agent: topics found per source, research checks (passed, insufficient, exempt), planned topics (crew or
      fallback, and outcome), and feedback trainings by result.
  - **Gauges from the database at scrape time**, the same on every replica (dashboards use `max`): items per state,
    the oldest item's wait per open or failed state (a stuck step shows without a threshold), topics per status, the
    pause and policy, discovery's last success and failures in a row, each X endpoint's last answer, X requests this
    month, the topic model (active, version, held-out AUC of model and weights), and outcome counts and mean 28-day
    clicks per topic source.
  - **Traces.** An `editorial.tick` span around every tick. The agent's flow and step spans, and the fetch spans of the
    X API, LiteLLM and callbacks, already cover the rest.
  - **Dashboard** in mrjithendar/monitoring (private, folder Jithendar.com, uid `jithendar-com-editorial-automation`).
    Rows: overview, pipeline, topic discovery and selection, X API, research and images, the SEO feedback loop, and log
    lines and traces.
- **No alerts.** Every useful editorial alert needs a threshold (how long is stuck, how many failures). Thresholds are
  the owner's (no preset numbers), so none is added here. The gauges are ready for one.

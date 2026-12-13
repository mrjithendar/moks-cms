## D-56 Split-flow approval instead of CrewAI human feedback
As the brief requires. Drafting flows end at `ready_for_review` with their state in `seo_flow_runs`; the web review UI
records the approval (v3 D-43 unchanged) and `POST /review/{id}/decision` starts `publish_flow`. CrewAI 1.15 has
`@human_feedback` / async pending feedback, which persists a paused flow; it isn't used because the approval must be
recorded and re-checked by the web app, and nothing should depend on a paused run surviving deploys. `publish_flow` is
refused for every trigger but `approval` (run-manager policy), and the decision endpoint is the only code that sets it.

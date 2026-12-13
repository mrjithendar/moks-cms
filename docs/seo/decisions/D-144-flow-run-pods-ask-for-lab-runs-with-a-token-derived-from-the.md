## D-144 Flow-run pods ask for lab runs with a token derived from the callback token (2026-12-04)

- **What broke.** new_article_flow's lab verification (#272) never ran in production. A flow-run pod (D-114) has no
  `SEO_AGENT_TOKEN`, by design (its Job template: "a run serves nothing"), so `POST /internal/lab/run` answered 401
  (new_article_flow #17, 2026-12-03, both commands). Behind that, the endpoint refused every body with 422: its
  `LabRunBody` model was defined inside `create_app`, and with `from __future__ import annotations` FastAPI read it as a
  missing query parameter. The 401s were added to the draft as one fact-check flag per command, with HTTP error text.
- **Decision.** The run pod sends `lab_run_token(callback_token)` (`app/execution/lab.py`: HMAC-SHA256 of a fixed
  context, keyed with `SEO_AGENT_CALLBACK_TOKEN`, which the run pods and the seo-agent already hold). Only
  `/internal/lab/run` accepts it, besides the agent token. No new Secret, setting or manifest change; it rotates with the
  callback token. Not chosen: mounting `SEO_AGENT_TOKEN` in run pods (it opens every agent endpoint), and a separate
  Secret (one more value to create and rotate through the deploy workflows).
- **Trade-off.** Whoever holds the callback token (the web app and the run pods) can ask the seo-agent for a lab run.
  The lab's own limits still apply: sandbox pods without a ServiceAccount token or egress, read-only `kubectl` verbs.
- **Errors.** A 422 (the lab will not run that command) is a warning on that command. Any other error, or no answer,
  stops the step: one note "The lab did not run (…); N commands in this draft not checked" and a run-log warning, instead
  of a flag per command. A command that ran and failed is still an error flag with its output.

"""Workflows (D-176, docs/seo/EXECUTION.md "Workflows"): what the execution engine knows about each flow beyond how to
run it.

A workflow is a flow (app/flows/: its CrewAI class, input model and lock target in SPECS) plus a definition:

- `definition.py`  WorkflowDefinition: version, output schema, retry policy, time limit, runs at once, pod resources,
                   credentials, the topic and article ids a run concerns, and the event triggers that start it after
                   another workflow's run ends (its dependencies);
- `catalogue.py`   the definitions declared in code. A flow without one gets the defaults: version "1", no retries, the
                   admin's time limit, no limit of its own, the Job template's resources and every credential;
- `registry.py`    the registry built from SPECS and the catalogue, checked when the service starts (unknown flows,
                   cycles in the dependency graph, triggers that would start an approval-only flow), and GET /workflows;
- `retry.py`       how many attempts a run gets and how long it waits between them (exponential backoff);
- `events.py`      starts the workflows that run after a run ended, once each (an idempotency key per pair), from the
                   process that recorded the end and again from a sweep if that process died first.

Nothing here runs a flow: app/runs.py (FlowRunner) does, in the service or in a pod of its own (app/execution/)."""

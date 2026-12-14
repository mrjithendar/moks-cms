## D-274 Lab runs log each step in words and join the caller's trace (2026-12-14)

- **Context.** A finished sandbox lab pod printed one 106-byte line for a whole run (installing the
  `sentence-transformers` set and running a command). seo-agent's own log was mostly httpx "HTTP Request: GET
  https://10.43.0.1/..." lines, one per Kubernetes API poll, and had no line for "lab run X started / finished". Nothing
  said what a lab run was for. Owner, 2026-12-14: "lab pod is not showing any logs. Check and enable logs and traces.
  Logs should make it clear what the lab run is for and what is happening in it."
- **Decision: pod logs.** `lab_runner.RunLog` writes one JSON line per step to stdout (Loki), each with a plain-English
  `msg`, `lab_run_id`, the pod name (`pod`), `trace_id` and `span_id`: `lab_run_started` (mode, purpose, run hint, what the run
  was given and why: emulator sidecars, the shared pool, the build sidecar), `lab_install` per install attempt (what,
  from the tool cache, attempt, seconds, ok or the reason), `lab_command_started` / `lab_command_finished` (exit code,
  seconds, timed out, output sizes only), `lab_command_retry`, `lab_emulators_ready`, `lab_emulator_fallback`,
  `lab_pool_setup`, `lab_install_fallback`, `lab_capture_saved` / `lab_capture_missing`, `lab_run_finished`,
  `lab_result_sent` / `lab_result_retry` / `lab_result_not_sent`, and `lab_callback_unclaimed` (name and its `message`
  field kept). Never a token or the command's output; the command text only after `redact_terminal_output`, at most
  300 characters. The command itself no longer sees `TRACEPARENT`.
- **Decision: seo-agent logs.** Every lab line carries an `event`, a plain-English message and the same `lab_run_id`
  as the pod: `lab_run_started`, `lab_job_created`, `lab_pod_scheduled` (node, image), `lab_pod_started` (start
  seconds), `lab_pod_not_started`, `lab_no_answer`, `lab_failover`, `lab_slot_wait` / `lab_slot_busy`,
  `lab_pool_wake`, `lab_pool_fallback`, `lab_run_finished` (exit code, verdict, seconds, install and command seconds,
  installs, node, failover layer) or `lab_run_not_started` (why), and `lab_research_started` / `lab_research_finished`.
  Existing event names (`lab_ready`, `lab_unavailable`, `lab_leftovers_*`, the flow's `lab_verified`, `lab_off`, …) are
  unchanged. The `httpx` and `httpcore` loggers are set to WARNING unless `LOG_LEVEL=DEBUG`; pod polls were never
  logged by the lab code itself.
- **Decision: traces.** One `lab.run` span per run (`lab.research` for research), under the HTTP server's span,
  which continues the caller's W3C `traceparent` header (the header itself is the parent only when there is no server
  span) (the flow's `lab_verify` and `call_lab_research` now send it), with `lab.mode`, `lab.run_id`,
  `lab.purpose`, `lab.exit_code`, `lab.verdict`, `lab.install_seconds`, `lab.command_seconds`, `lab.node`,
  `lab.failover_layer`. Each pod attempt is a `lab.attempt` child, and its `traceparent` goes into the pod as
  `TRACEPARENT`. The pod's steps (`lab.install`, `lab.command`, `lab.emulators`, `lab.research`) come back with the
  result and seo-agent records them as children of the attempt (only `lab.*` names and scalar `lab.*` attributes, at
  most 60, times kept inside the attempt: the pod is untrusted).
- **Why not an exporter in the pod.** The lab image has no OpenTelemetry SDK, and the Python base set it would join is
  also what article commands import. Sending spans from the pod would also need egress from `seo-lab-sandbox`, the pod
  that runs untrusted article commands, to the shared collector, which accepts logs and metrics as well as traces. The
  relay through the callback needs neither, so jithendar.com is unchanged. A pod that never calls back loses its step
  spans; its log lines still carry the trace id.
- **New request field.** `POST /internal/lab/run` takes an optional `purpose` (at most 200 characters), which the flow
  fills with "command block N of draft D in flow run R".

## D-252 Lab callbacks go to the pod that started the run (2026-12-14)

- **Why.** D-250 keeps the old pod's lab Jobs alive during a rolling update, but their callbacks went through the
  `seo-agent` Service (`SEO_LAB_CALLBACK_BASE_URL`). With both pods Ready, a run started by the old pod could call
  back to the new pod, which does not know the run's token, answers 401 (D-247), and the result is lost. The research
  MCP URL (`/internal/lab/research-mcp/<job>`) had the same problem.
- **Change.** `LabManager` builds every lab Job's `LAB_CALLBACK_URL` and `LAB_RESEARCH_MCP_URL` from
  `http://<POD_IP>:<port>` when `POD_IP` is set: this pod's own address, from the downward API (`status.podIP`,
  jithendar.com `kubernetes/seo-agent-40-seo-agent.yaml`). The port is the one in `SEO_LAB_CALLBACK_BASE_URL`
  (8080 when it names none). An IPv6 address is bracketed. No `POD_IP`, or a value that is not an IP address, falls
  back to `SEO_LAB_CALLBACK_BASE_URL` as before. The base in use is logged with `lab_ready` (`callback_base`).
  No new setting.
- **Network.** NetworkPolicy `seo-agent` admits the lab pods (`seo-lab-sandbox`, `seo-lab-k3s-ro`,
  `seo-lab-research`) on 8080 by pod label, and their egress policies allow `app: seo-agent` pods on 8080. Policies
  match pods, not Service addresses, so a pod-IP call passes the same rules. Istio: `allow-known-callers` in
  namespace jithendar matches source namespaces only (no host rule); with STRICT mTLS a meshed pod fetched
  `http://<seo-agent pod IP>:8080/healthz` and got 200 (checked live 2026-12-14).
- **Limit.** If the starter pod is gone, its pod IP answers nothing (or a later pod may reuse the IP and answer 401):
  the runner's retries end and the run is lost, as before; D-250's cleanup deletes the Job.
- **Tests.** `test_lab_pod_callback.py`: `POD_IP` replaces the Service and keeps its port; IPv6 is bracketed;
  no or a bad `POD_IP` falls back; the manager reads `POD_IP` from the environment; command and research Jobs carry
  the pod-IP callback and research-MCP URLs.

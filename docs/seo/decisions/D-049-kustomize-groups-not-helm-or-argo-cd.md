## D-49 Kustomize groups, not Helm or Argo CD
The site has no Helm chart and isn't an Argo CD app (D-08). The agent is a new manifest group `seo-agent-*.yaml`
(`scripts/manifests.sh seo-agent`), applied by a person once its Secret and pgvector exist. CI renders it, and applies
the Deployment, Service and ConfigMap kinds only via the existing applier. `CronJob` is classified as manual (a
schedule that runs workloads stays a person's decision). The reindex CronJob calls the service and then the Istio
sidecar's `/quitquitquit`, so the Job completes in the mesh. The Deployment uses `Recreate`, so two pods never drive
the same runs.

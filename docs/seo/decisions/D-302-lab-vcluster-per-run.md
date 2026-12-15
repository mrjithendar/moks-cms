## D-302 Lab: a throwaway vCluster per run, in namespace moks-lab (KAN-130, 2026-12-14)

- **Why.** Owner decision 2026-12-14 (KAN-130, second half; the large size is D-288): a lab run may get a throwaway
  Kubernetes cluster of its own for articles that `kubectl apply`, roll out or `helm install`. vCluster v0.38 with the
  "k8s" distro (k3s was dropped in vCluster v0.33), one cluster per run, in its own namespace `moks-lab` (not
  `jithendar`), so the wide rights a vCluster needs in its namespace reach no app Secret. No privileged pods, nothing
  installed on the nodes. Images only from GHCR.
- **Versions.** Chart and syncer vCluster 0.38.0 (the latest v0.38.x release on 2026-12-14; 0.38.1 is still an rc),
  `ghcr.io/loft-sh/vcluster-oss:0.38.0`, the chart's Kubernetes `ghcr.io/loft-sh/kubernetes:v1.36.6`, CoreDNS
  `coredns/coredns:1.14.2` (what vCluster 0.38.0 runs for Kubernetes 1.36) and `alpine:3.20` (its /etc/hosts rewrite).
  All four are copied by digest into `ghcr.io/mrjithendar/lab-emulators` (`.github/lab-emulator-images.txt`,
  amd64 + arm64) and only those copies are named.
- **How a run asks.** The fence attribute `cluster="vcluster"` on a `verify="sandbox"` block, or `lab:cluster=vcluster`
  in the command, the style of `size="large"` / `lab:size=large`. `POST /internal/lab/run` takes `cluster`. A run with a
  cluster always gets the large size (owner: vCluster requires it) and so takes one of the `SEO_LAB_EMULATOR_MAX_RUNS`
  run slots. A session gets one cluster when any of its blocks asks; the negative control gets one when a step had one.
  With a cluster, kubectl and helm are tried instead of "can't verify: needs a live Kubernetes cluster". `capture_output`
  runs a tagged kubectl command in the sandbox instead of k3s-ro. The attribute is removed from the article.
- **What the agent does.** Settings `SEO_LAB_VCLUSTER_TEMPLATE` (the rendered chart, jithendar.com ConfigMap
  `seo-agent-lab-vcluster`) and `SEO_LAB_VCLUSTER_NAMESPACE` (`moks-lab`); no code defaults, both set = on. In its run
  slot, before the Job (`execution/lab_vcluster.py`): the template's Service, then its config Secret and Deployment
  owned by that Service, all named `lab-vc-<run id>` and labelled like a lab Job (managed-by, starter pod). It waits up
  to `SEO_LAB_START_TIMEOUT_SECONDS` for the control plane to be Ready and for vCluster's kubeconfig Secret
  `vc-<name>`, stopping early on a refused pod (quota), an unschedulable pod or a failed pull; a cluster that does not
  start is a run that did not start. The kubeconfig goes to the lab pod as `LAB_KUBECONFIG`; the runner writes it to a
  0600 file, sets `KUBECONFIG` and removes the variable. After the run, whatever happened, the agent deletes the
  Service: vCluster owns everything it made by the same Service (checked on the cluster), so the garbage collector
  deletes the rest. The leftover sweep (D-247, D-250) deletes clusters of a starter pod that is gone, by their Service.
- **Rights.** jithendar.com `kubernetes/flow-runs-20-moks-lab.yaml`, applied by k8s-deployments "Contabo k3s CI access":
  Role `seo-agent-vcluster` in `moks-lab` for `jithendar/seo-agent-manager`: services, secrets and deployments create,
  get, list, delete; pods get, list. Nothing elsewhere, no RBAC objects, no exec. The control planes run as one shared
  ServiceAccount `lab-vcluster` with the chart's own Role (unchanged) and their pods as `lab-vcluster-workload` (no
  rights, no token), so the agent never makes RBAC; whoever may create a Deployment in `moks-lab` has `lab-vcluster`'s
  rights there, which is why the namespace holds nothing else.
- **Limits (no number chosen).** The control plane's limits are the default run size (1 CPU / 512Mi; measured 363 MB
  idle, 370 MB with three pods), its requests the chart's. LimitRange: containers default to the default run size,
  none above the large size. ResourceQuota: `limits.cpu` 8, `limits.memory` 8Gi = `SEO_LAB_EMULATOR_MAX_RUNS` (4) ×
  the large size. Owner, not set: caps on pods, Services, PVCs and `requests.storage` in `moks-lab`.
- **Network.** `moks-lab` is outside the mesh. Its pods reach each other and the cluster DNS, the control planes the
  host API; no internet (the nodes still pull images). Only lab sandbox pods reach a control plane's port 8443 from
  outside (jithendar.com `seo-lab-sandbox` egress). The kubeconfig names `https://<name>.moks-lab:443`, which the
  control plane's certificate covers (`.svc` is not in it).
- **Writer.** While both settings are set, the lab note says how to ask, that KUBECONFIG is set, the cluster is empty,
  starts in about a minute, has no internet and takes a run slot, and to ask only when a block needs a cluster.
- **Since D-324 (2026-12-15).** Each cluster runs in a slot namespace of its own, `moks-lab-1`..`moks-lab-4`
  (`SEO_LAB_VCLUSTER_NAMESPACES`): vCluster refuses a second cluster in one namespace.

## D-325 Lab: one slot namespace per vCluster, moks-lab-1..moks-lab-4 (KAN-130, 2026-12-15)

- **Why.** Owner decision 2026-12-14, after two concurrent cluster runs both crash-looped: vCluster 0.38 refuses a second
  virtual cluster in one namespace ("there is already a virtual cluster in namespace moks-lab; creating multiple
  virtual clusters inside the same namespace is not supported"). D-302 put every run's cluster in `moks-lab`. Now each
  cluster gets a slot namespace of its own: `moks-lab-1`..`moks-lab-4`, as many as `SEO_LAB_EMULATOR_MAX_RUNS` (4).
- **Setting.** `SEO_LAB_VCLUSTER_NAMESPACES`, comma-separated (jithendar.com ConfigMap:
  `moks-lab-1,moks-lab-2,moks-lab-3,moks-lab-4`). It replaces `SEO_LAB_VCLUSTER_NAMESPACE`, which is still read as one
  slot when the list is unset. No code default; template and list both set = on.
- **Taking a slot.** A slot is free when this process does not hold it and the namespace has no `lab-vc-*` Service or
  Deployment and no pod that has not ended (a deleted cluster's pods still stopping count against the slot's quota).
  An asyncio lock makes "check, then mark held" one step, so two runs in one pod never pick the same slot; other pods'
  clusters (a rolling update) are seen in the namespace itself. A namespace that cannot be read counts as busy. The
  slot is released after the cluster is deleted.
- **No free slot.** The run waits, checking every 2 s (the cluster start's own poll), within the cluster's start time
  (`SEO_LAB_START_TIMEOUT_SECONDS`): the wait and the start share that one limit, no new timeout. Still none = a run
  that did not start ("no vCluster slot free"), so the command is "Not verified", never a failure of the article.
- **Template.** The rendered chart keeps the namespace it was rendered for. `TEMPLATE_NAME.<that namespace>` (the
  kubeconfig's server) becomes `<run name>.<slot>`; the certificate vCluster makes covers `<name>.<its namespace>`.
- **Leftover sweep.** Lists the run Services in every slot namespace and deletes each where it is (D-302 rules).
- **Manifests.** jithendar.com `kubernetes/flow-runs-20-moks-lab.yaml` makes the four namespaces, each with what
  `moks-lab` had (the control planes' ServiceAccounts and Role, Role `seo-agent-vcluster` for
  `jithendar/seo-agent-manager`, LimitRange, three NetworkPolicies) and a quota of one large run each (2 CPU / 2Gi,
  D-288): 4 × 2 CPU / 2Gi = the same 8 CPU / 8Gi as before. The sandbox pods' egress allows port 8443 in all four.
- **Old `moks-lab`.** No longer used; CI access only applies, so it stays until the owner deletes it
  (`kubectl delete namespace moks-lab`).

## D-233 A lab pod that does not start is tried again: another node, the other CPU type, the previous image (KAN-99, 2026-12-14)

- **Why.** Step 8 of the lab plan. A lab pod can fail to start for reasons that say nothing about the article: a node
  that cannot pull the image (worker-2's IPv6 pulls in KAN-22), a bad new lab image, no room on a node. Until now the
  run only reported "did not start" and the command stayed unverified.
- **Decision.** `SEO_LAB_FAILOVER` names the layers to try, in order, each once: `node` (the same Job kept off every
  node that already failed, `kubernetes.io/hostname NotIn`), `arch` (off nodes of the failed node's CPU type,
  `kubernetes.io/arch NotIn`; the lab image is multi-arch, so the other node pulls its own build), `digest` (the image
  digest of the last lab run that started, instead of the build's tag). Empty, the default, is no failover: the order
  is the owner's (plan decision 5). Failover happens only when the pod did not start; a command that ran, whatever its
  exit code, is never run again.
- **Faster "did not start".** The manager now stops waiting as soon as the pod is unschedulable or its image pull fails
  (`ErrImagePull`, `ImagePullBackOff`, `InvalidImageName`), and says which: "the node worker-2 could not pull the lab
  image (…)", "no node can take the lab pod (…)".
- **What the manager learns.** Each run reports its node (`LAB_NODE_NAME`, downward API) and CPU type; the manager keeps
  node → CPU type and the last good image digest in memory (lost on restart: the layers then skip, and say so, until a
  run has started). seo-agent cannot read Node objects, so this is how it knows a node's CPU type.
- **Labels.** The result carries `failover_tried` (each layer, and whether it started or was skipped and why) and
  `failover` (the layer the command ran on). lab_verify adds a warning when the command ran on the other CPU type or
  the previous image ("Verified after a lab failover, on …"); another node runs the same image on the same CPU type, so
  it is not flagged. The flow's HTTP wait allows one start time per layer.
- **Not built: qemu.** Running the other CPU type's build on the same node needs qemu binfmt registered on the node,
  which needs a privileged DaemonSet (an owner decision). All four Contabo nodes are amd64 today, so the `arch` layer
  finds no node and is reported as "did not start (no node can take the lab pod)" until an arm64 node joins.

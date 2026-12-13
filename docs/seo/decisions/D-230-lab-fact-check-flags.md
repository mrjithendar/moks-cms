## D-230 Lab fact-check flags say what really ran (KAN-95, 2026-12-14)

- **Why.** Step 4 of the lab plan: only a clean run of the listed tool counts as verified. Before this, a command that
  needs something the lab never has (Docker, cloud keys, a cluster) ran, failed and became a fact-check *error* that
  said nothing about the article, and a pass on another tool version was silent.
- **Can't verify in the lab.** `app/execution/lab_limits.py needs_outside()` reads each marked command before it is
  sent: container daemon (docker/podman/nerdctl/buildah run, build, ps…), cloud provider CLIs (aws, gcloud, az, doctl…
  except version/help, or pointed at an emulator with `--endpoint-url`/`AWS_ENDPOINT_URL`), terraform/tofu/terragrunt
  init/plan/apply/…, ansible-playbook against hosts (not `--syntax-check`), systemctl/journalctl, and Kubernetes CLIs
  in the sandbox except their offline subcommands (`helm template`, `kustomize build`, `kubectl --dry-run=client`…).
  Such a command is not run; it gets the warning "Can't verify in the lab: the command needs …". In `k3s-ro` mode
  Kubernetes reads stay with the lab's own safety rules.
- **Warnings for a pass that is not the article's setup.** On an emulator (the lab result's `emulators`, ready for
  step 5): "Verified on emulator, not the real service". On a fallback: unchanged from D-225. Another version: when the
  draft names `<tool> <version>` and the lab ran a listed tool at a different version, "Verified with helm v3.17.2, but
  the article names helm 3.9.0".
- **Proposed additions.** A missing tool that is on no list (not a base command, not a `[tools.X]`) gets "Proposed
  addition: [tools.X] in lab_tools.toml (version, download URL, sha256 from the project's published checksums)" and
  the run records `proposed_tools`. The owner approves by PR (plan decision 4 still open: Settings or PR).
- **Fallbacks stay warnings.** Plan decision 9 (may a fallback ever count as fully verified) is unanswered, so a
  fallback is always a warning; no setting is added until the owner answers.
- **Writer note and run log.** `lab_tag_note()` tells the writer not to mark commands that need a daemon, cloud
  credentials, a cluster, hosts or systemd, and still lists every installable cache tool (D-225). The run log adds the
  can't-verify count, tools installed and fallbacks used; the step detail adds `cant_verify` and `proposed_tools`.
- **Not done.** Grafana panels for installs, cache hit rate and fallback rate (the agent logs the fields; panels are
  for the monitoring repository).

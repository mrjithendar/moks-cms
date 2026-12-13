## CI deploy of manifests to minikube (2026-11-04, owner request)

New `.github/workflows/deploy-minikube.yml` (existing workflows unchanged): plan on PRs, apply on `master` when
`k8s/**` changes and `MINIKUBE_DEPLOY=true`. Only application kinds in namespace `jithendar`
(`scripts/ci-app-manifests.py`); RBAC, Secrets, ServiceAccounts, quotas and cluster-scoped objects stay manual. New
ServiceAccount `github-ci-applier` (`k8s/85-ci-applier.yaml`, in the kustomization), kubeconfig template
`.github/jithendar-ci-applier.yaml`, setup `scripts/setup-ci-applier.sh`; docs in DEPLOYMENT.md.

- **Checked:** filter on both renders (30 applied, 21 held back, unknown kinds and other namespaces exit 2); server
  dry-run and diff of the exact files with the owner's context (only pending change: `strip-trace-headers`);
  applier RBAC server dry-run; workflow YAML parses; `bash -n` on the setup script.
- **Not checked:** the workflow on GitHub, and the Role as the ServiceAccount itself (it does not exist until
  `scripts/setup-ci-applier.sh` runs; the script dry-runs every object as the ServiceAccount before storing the
  token). actionlint and shellcheck pass on the workflow and setup script.

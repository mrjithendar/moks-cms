## D-66 Kube-context guard: explicit or confirmed, never hard-coded
Every cluster-changing script sources `scripts/lib/kube-context.sh`. It resolves the context from `KUBE_CONTEXT` or, failing
that, the current context (no name is hard-coded, so the 2026-11-10 removal of `--context mk4` stands), checks that it
exists, prints it with its API server, and pins every kubectl call to it with `--context` (a `kubectl config
use-context` in another terminal can't redirect a running script). Only an implicit context is confirmed, and only on a
TTY with `YES` ≠ 1, so CI and pipes never block. Calls that bring a generated kubeconfig (`--kubeconfig`, the CI
setup scripts) use `command kubectl` to bypass the wrapper. `manifests.sh` only prints and has no guard. Tested with
a stub kubectl in plain bash (bats isn't installed here or on the runner image by default).

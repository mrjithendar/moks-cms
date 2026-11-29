"""Isolated execution (D-114, docs/seo/EXECUTION.md): one Kubernetes Job, so one pod, per flow run.

- `kube.py`     the few Kubernetes API calls the manager makes, with its own ServiceAccount;
- `jobs.py`     the Job built for one run from the deployment's template, and what a Job's status means;
- `manager.py`  the execution manager: creates a Job per queued run, records runs whose pod ended without saying so,
                removes finished Jobs and collects the pods' metrics.

The pod itself is app/runner.py. Nothing here runs a flow."""

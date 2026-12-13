## D-69 One generated alerts file for the miniKube repo
`scripts/build-alerts.py` combines the SEO and news groups into `docs/seo/alerts-for-minikube-repo.yaml`; the sources
stay where they were (D-12). CI checks staleness and runs `promtool check rules` from the pinned `prom/prometheus:v3.5.0`
image; promtool isn't installed on this machine (and downloading it was not allowed), so local runs do structural checks.

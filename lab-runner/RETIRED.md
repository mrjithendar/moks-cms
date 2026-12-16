# Retired (D-405, 2026-12-16)

This standalone runner was merged in Phase 17 (moks-cms #733) under the old plan and was never installed on
`linux-lab`. The owner's new plan (Jira KAN-188) runs Lab work as Kubernetes Jobs on `linux-lab`, joined to the K3s
cluster as a dedicated tainted worker. The code stays for reference (its probes inform Phase 19) and is removed only
after parity and the owner's explicit approval (Phase 25). See `docs/seo/decisions/D-405-lab-on-k3s-dedicated-worker.md`.

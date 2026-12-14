## Lab: `terraform init` fetches its provider (D-261, 2026-12-14)

- Turned on the Terraform and apt mirrors (jithendar.com #90). A live `apt-get install tree` worked through the cache.
- A live `terraform init` for `hashicorp/random 3.7.2` failed: the provider retry missed Terraform's wrapped error.
  Fixed the pattern, fetch exact pins as pinned, and create the empty mirror folder (D-261).

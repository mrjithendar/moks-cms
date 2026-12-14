## D-261 Lab: `terraform init` fetches a provider when the error wraps, and fetches an exact pin as pinned (KAN-94, 2026-12-14)

- **Why.** With the Terraform provider mirror on (jithendar.com #90), a live sandbox run of `terraform init` for
  `hashicorp/random` `3.7.2` failed with "cannot search /tmp/tf-mirror: lstat … no such file". The runner's retry never
  fetched the provider. Terraform wraps its error text, so "provider" and "hashicorp/random" were on different lines,
  and the pattern only allowed one space between them. Even when found, the newest release was fetched, so an article
  pinning an older provider would still fail `init`.
- **Change.** In `seo-agent/app/lab_packages.py`:
  - The provider pattern allows any whitespace between "provider" and the address.
  - An exact pin, read from init's `- Finding <ns>/<type> versions matching "X.Y.Z"` line, is fetched as pinned. Any
    other constraint still gets the newest release. `lab_runner.py` passes stdout with stderr so the pin is seen.
  - `mirror_env` creates the empty `tf-mirror` folder, so a first `init` says "no versions" instead of "no such file".
- **Tests.** `tests/test_lab_mirrors.py`: the wrapped error from the live run plus the stdout pin fetch `3.7.2`, not
  the newest.

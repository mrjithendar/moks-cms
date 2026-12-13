## D-229 The lab tool cache gets the DevOps and cloud CLI tools, and skips a failing download for a while (KAN-93, 2026-12-13)

- **Why.** KAN-93 (step 2 of the lab plan) ships the tool cache with Groups B (DevOps and automation) and E (cloud
  provider CLIs) on the list, a test that blocks the cache, and an option that keeps failing skipped until it works
  again. D-225 shipped the cache with only kustomize and sops.
- **Tools.** Every Group B/E tool that ships as one Linux binary (or an archive holding one) for amd64 and arm64 *and*
  publishes checksums is now `install = "cache"` in `lab_tools.toml`, at its latest release. Each sha256 was compared
  with the project's published checksum file (or per-file `.sha256`), and each archive member was checked to exist.
  The list's new `arch_names` field gives the name a project uses for an architecture in its file names (`x86_64`,
  `aarch64`, `64bit`, `x64`…); `{arch}` in `url` and `member` is filled in with it. The cache URL path still uses
  amd64/arm64. 49 tools added (51 cache tools with kustomize and sops).
- **Left out, and why.** No published checksums: age, age-keygen, copilot, direnv, k3d, kube-linter, mongosh,
  railway, supabase, websocat (the plan's rule: nothing installs without a checksum); pulumi (its download did not
  match its published checksum). Not one binary: aws CLI v2, gcloud, az,
  sam, func, oci, linode-cli (pip or installers: step 3's pip mirror), cdk, wrangler, vercel, netlify, heroku,
  neonctl (npm: step 3), ansible and pre-commit (pip: step 3), docker CLI, podman, buildah, skopeo (step 9). Not
  checked yet: ibmcloud, aliyun, ovhcloud, atlas, cloudquery, krew, argo, hey.
- **CI.** A new step in the PR lab image job, `lab_tools.py check --cache-tools <arch>`, downloads every cache tool for
  that architecture from its listed URL (sha256 checked) inside the built image and runs its `check`, expecting the
  listed version. A cache tool is never in the image, so this is the only run before a lab run needs it.
- **Skipping.** When the cache's upstream download for a file fails, the cache answers 503 for that file for
  `LAB_TOOL_CACHE_SKIP_SECONDS` (env on the lab-tool-cache Deployment; 0, the default, never skips: the owner sets the
  time, plan decision 5) instead of trying the slow failing download again for every run. The lab runner treats 503
  as final for the run: no further tries, straight to the tool's fallbacks, and the run reports "skipped by the tool
  cache". After the skip time the next request (or prefetch) downloads again; that is the health check, and a good
  download ends the skip (`tool_cache_recovered`). `GET /skipped` lists what is skipped now.
- **Cache blocked.** Tested with the cache unreachable: the command still runs, bash says the tool is missing (exit
  127), and the report lists both the tool and its fallback as install errors.
- **Storage.** About 1.7 GB per architecture with both architectures prefetched; the 10Gi volume holds it.

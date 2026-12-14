## D-262 Lab: the BuildKit sidecar is on, non-root with only SETUID/SETGID (KAN-100, 2026-12-14)

- **Why.** The owner turned on the rootless BuildKit sidecar (D-239) on 2026-12-14, with seccomp and AppArmor
  `Unconfined` for that one container. The lab container stays locked down.
- **Tested on the cluster** (throwaway pods in `jithendar`, same image, a `FROM scratch` build):
  - `allowPrivilegeEscalation: false` fails: `newuidmap: Could not set caps`.
  - `capabilities.drop: [ALL]` fails: `fork/exec /usr/bin/newuidmap: operation not permitted`.
  - `readOnlyRootFilesystem: true` fails: rootlesskit cannot create its state directory.
  - `runAsNonRoot: true` plus `drop: [ALL]`, `add: [SETUID, SETGID]` builds.
- **Change.** `seo-agent/app/execution/lab_build.py`: the `buildkitd` container now sets `runAsNonRoot: true`,
  drops all capabilities but SETUID/SETGID (newuidmap's file capabilities), and states `allowPrivilegeEscalation:
  true`. Still uid/gid 1000, never privileged, seccomp/AppArmor `Unconfined` on this container only.
- **Admission.** No exception needed: the namespace has no Pod Security labels, Gatekeeper denies only privileged
  containers and host access, and the practice-sandbox admission policies match only practice-sandbox pods.
- **Switch.** jithendar.com sets `SEO_LAB_BUILD_MEMORY_LIMIT` and `SEO_LAB_BUILD_STATE_SIZE`.
- **Tests.** `tests/test_lab_build.py` checks the new fields.

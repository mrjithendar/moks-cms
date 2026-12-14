## Lab: BuildKit sidecar on (D-262, 2026-12-14)

- Tested which security settings rootless BuildKit allows on the cluster: non-root, all capabilities dropped but
  SETUID/SETGID, privilege escalation allowed, seccomp/AppArmor `Unconfined` on that container only.
- The sidecar now sets them (D-262); jithendar.com turns the switch on.

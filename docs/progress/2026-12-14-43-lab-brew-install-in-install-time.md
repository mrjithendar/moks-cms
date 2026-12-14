## Lab: `brew install` in the install time (D-271, 2026-12-14)

- `brew install wget` and `brew install yq k9s` timed out in the command's 50 s: unpacking the bottles at 500m CPU
  took longer than the command's time, while the cache served them in seconds.
- The lab runner now runs a command's plain `brew install <formula…>` calls before the command, through the
  bottles-only wrapper, in the install time (LAB_INSTALL_TIMEOUT_SECONDS). The command's own `brew install` finds
  them installed. Failures go into `install_errors`; flags and odd forms are left to the command.
- The 50 s command limit and the CPU stay as they are.

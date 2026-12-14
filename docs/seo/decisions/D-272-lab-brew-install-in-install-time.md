## D-272 Lab: `brew install` runs in the install time, before the command (KAN-94, 2026-12-14)

- **Problem.** A sandbox command's `brew install` ran inside the command's own 50 s, at 500m CPU. The tool cache
  serves the bottles in seconds; unpacking them is the slow part. `brew install jq` and `brew install yq` passed, but
  `brew install wget` (about 11 bottles) and `brew install yq k9s` timed out.
- **Change.** Before the command runs, the lab runner finds its `brew install <formula…>` calls and runs
  `brew install` for those formulae itself, through the same bottles-only wrapper (D-269), inside the install time
  (LAB_INSTALL_TIMEOUT_SECONDS, D-254), like the Python sets, npm tools, cache tools and providers. The command's own
  `brew install` then finds them installed and returns fast. The command's 50 s and the CPU are unchanged (owner
  numbers).
- **What is found.** Only plain calls: `brew install` at the start of a shell command (after `;`, `&&`, `|`, `(`, a
  newline, `then`, `do`, `else` or `sudo`) whose every argument is a plain formula name. A call with a flag, a tap or
  file path, a quote, a redirect or a variable is left to the command itself.
- **Retries and errors.** The install is tried LAB_INSTALL_ATTEMPTS times, LAB_INSTALL_WAIT_SECONDS apart; a wrapper
  refusal (D-269) or an unknown formula is not tried again. A failure goes into `install_errors` with brew's last
  output, and the command still runs its own `brew install`. Running past the install time says so, as the other
  installs do. Installed formulae are listed as `brew <name>` in `installed`.

## Lab: Homebrew bottles only, from homebrew/core (D-269, 2026-12-14)

- The owner's rule (KAN-91): any formula in homebrew/core, bottles only, never from source; the list refreshed daily.
- The `brew` wrapper is now first on PATH and refuses source-build flags, other taps, casks and formulae (or
  dependencies) with no bottle for this CPU, with a clear message. Tried in a pod: `-s`, `--HEAD`, a tap formula,
  `--cask`, `brew tap` and `argp-standalone` (no Linux bottle) were refused; `brew install jq` still works.
- The package list is revalidated on every run through the tool cache (D-255), so it is never more than a request old.

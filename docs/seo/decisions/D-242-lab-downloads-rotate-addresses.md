## D-242 Lab downloads: a short handshake timeout, the next address on every try, six tries (KAN-93, 2026-12-14)

- **Why.** From the cluster about half the TLS handshakes to Fastly and GitHub CDN addresses
  (release-assets.githubusercontent.com, dl.k8s.io, pypi.org) stall while TCP connects fine. A download had one 120 s
  timeout for everything and 3 tries, so a stalled handshake held a tool for minutes and the cache's prefetch stalled.
- **Decision.** `lab_tools._download_to` (the cache, `install_tool` and the CI check all use it) now:
  - resolves the host and connects try number n to address n (round robin over the distinct addresses), so a bad
    address is not tried again straight away; redirects use the same rule;
  - gives TCP connect + TLS handshake their own timeout, `LAB_DOWNLOAD_CONNECT_TIMEOUT_SECONDS` (default 15), and
    reading its own, `LAB_DOWNLOAD_READ_TIMEOUT_SECONDS` (default 120, as before);
  - tries `LAB_DOWNLOAD_ATTEMPTS` times (default 6), pausing 1, 2, 3, 4, 5 s between tries.
- The defaults are the coordinator's numbers for this fix; all three are environment settings. Standard library only.
  Through a proxy the proxy picks the address. Package mirrors (`app/tool_mirrors.py`) are not changed.

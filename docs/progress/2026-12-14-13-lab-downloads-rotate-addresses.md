## Lab downloads rotate addresses, short handshake timeout, 6 tries (D-242, KAN-93, 2026-12-14)

- `seo-agent/app/execution/lab_tools.py`: `_RotatingHTTPSConnection`, `_RotatingHTTPSHandler`, `_open`;
  `_download_to` tries `ATTEMPTS` times with a short pause.
- Tests: `seo-agent/tests/test_lab_tool_cache.py` (address rotation + handshake timeout, retries with pauses).

## Lab download test no longer depends on the shell's proxy (Phase 02 follow-up, 2026-12-15)

- Root cause: `test_each_download_try_goes_to_the_next_address_with_a_short_handshake_timeout` passed in CI and
  failed on any machine with `HTTPS_PROXY` set. urllib then tunnels through the proxy, so
  `_RotatingHTTPSConnection.connect` takes its proxy branch (`super().connect()`, which calls
  `socket.create_connection(address, timeout, source_address)`), and the test's two-argument fake raised `TypeError`.
  The product code was correct: through a proxy the proxy resolves the host, so no address rotation applies.
- `seo-agent/tests/test_lab_tool_cache.py`: the test clears the proxy variables first, and a new test pins the proxy
  path (every try goes to the proxy, no DNS lookup by the Lab).
- Results: `pytest tests/test_lab_tool_cache.py` 52 passed with and without `HTTPS_PROXY`; `ruff check app tests` clean.

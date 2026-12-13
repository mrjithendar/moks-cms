## D-38 E2E-only verification origin
`SEO_VERIFY_FETCH_ORIGIN` lets a local E2E run verify against `http://localhost:…` (the SSRF-safe fetcher refuses
loopback by design). Ignored when `APP_ENV=production`; only `localhost` / `127.0.0.1` accepted.

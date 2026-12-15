## Lab similarity 0.9 and log text cap (D-325, KAN-140, KAN-136, 2026-12-15)

- jithendar.com #111: `SEO_LAB_EXPECT_SIMILARITY: "0.9"` in ConfigMap `seo-agent-config`.
- seo-agent `app/execution/lab.py`: `LOG_TEXT_MAX = 500`, `cap_log_text`; `_ev` caps `msg` and `purpose`.
  `app/lab_runner.py` (lab image, file already copied by Dockerfile.lab): `RunLog.emit` caps the same two fields.
- Docs: `docs/settings/seo-agent.md` rows for the similarity and lab logs.
- Tests: `seo-agent/tests/test_lab_logs.py`.

## Quantities with units are claims, checked by value (D-377, KAN-164, 2026-12-16)

- "Requires 8 GB of memory", "retains backups for 7 days" and "timeout is 30 seconds" are now claims of kind
  *quantity*; units are converted exactly, so 8192 MB supports 8 GB and 0.5 minutes supports 30 seconds.
- Evidence with the same subject and another value (16 GB, 30 days, port 8443) contradicts the claim (medium
  confidence, blocks a crew draft); 8 GB against 8 GiB needs a person.
- The writer check and the research evidence check compare quantities by value too.
- No migration. Tests: `tests/quality-claims.test.ts`, `seo-agent/tests/test_quantities.py`. Rollback: revert.

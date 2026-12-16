## How we tested this: a pass needs the lab's signature (2026-12-16)

Follow-up to #629 from the Phase 15 review (D-349 addendum "a pass needs the lab's signature").

- **Problem.** The reader page checked a record's checksum, but that checksum has no key: whoever can store a record
  can compute one for a made-up pass.
- **Change.** The lab manager (`POST /internal/lab/run`) signs each run it started: mode, time, and per command (or
  per session block) the command's digest, exit code and timeout, HMAC-SHA256 keyed from SEO_AGENT_TOKEN, which the
  flow pods that post records do not hold. The flow copies it into the record (`lab_attestation`) and names the
  article's own code when it wraps it in a script (`attest`). The web page derives the same key and shows "passed"
  only when the signature verifies for this command, block and mode with exit 0; the pass is dated by the signature.
- **Effect on live posts.** Records written before this change have no signature, so their passes show as "Needs a
  person to check" until the next lab run or weekly re-verification of that post.
- **Tests.** `seo-agent/tests/test_verification_records.py` (signing, tampering, other key, script and session items,
  digest rules, fixture rebuilt), `tests/test_drafting_and_lab.py` (endpoint signs; records built by a flow pod with
  no agent token carry a valid attestation), `tests/verification-summary.test.tsx` (six forged or mismatched
  attestations with valid checksums, no key, dated by the signature, session blocks, the Python-signed fixture).
- **Migration.** None. **Rollback.** Revert the commit.

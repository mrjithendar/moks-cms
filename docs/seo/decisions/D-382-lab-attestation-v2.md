## D-382 Lab attestation v2: signed output, runtime facts and article; v1 shown as partial (KAN-182, 2026-12-16)

- **Why.** KAN-182 (requirement 07, P0): a reader's "How we tested this" section must not show a pass that the lab
  did not see, nor claim isolation the lab did not record. D-349's attestation (v1, #638) signs only the command and
  its exit code. The record's own checksum is unkeyed (anyone who can write a record can recompute it).
- **Reproduced on master a667c69.** A v1 record whose `output` was replaced and checksum recomputed, with its
  `article_id` changed to another post, was still shown as **Passed** with the edited output, the environment
  "Isolated sandbox container" (a name the record writes for itself), and the hardcoded line "Examples ran in a
  disposable, isolated test environment, not on real or production systems". A Git article's lab report was stored
  as sent: an unsigned "passed" record was kept as passed (the page then hid it, but the stored record still said
  passed).
- **What changed.**
  1. seo-agent `verification_record.attest_run` signs attestation **v2** (HMAC-SHA256, same key: SEO_AGENT_TOKEN,
     context "moks-cms/lab-attestation v1"): per item the command digest, exit code, timeout and
     `output_sha256` (sha256 of the output the record stores, `record_output`, the same function `build_record`
     uses); `record_schema`; `runtime` (mode, image digest, arch, emulation, runtime class, whether the pod had an
     API token, its own vCluster, whether the Job was deleted), taken from the lab manager's own Job spec and pod
     status (`lab.py`), never from the pod's report; and `subject` ({article_id, revision_id}) that the lab flow sends
     with each run (`lab_verify.run_subject`, `/internal/lab/run`). Record schema 2.
  2. `build_record` no longer writes "Isolated sandbox container" or "Disposable Kubernetes cluster": the name comes
     from `environment_label`, which claims nothing without runtime facts.
  3. Web `verification-summary.ts`: `verifyAttestation` reads v1 and v2. v2 is a **full** attestation when the
     stored output's sha256 matches the signed one and the subject names this post (`articleId`) or one of its own
     drafts (`revisionIds`: a section rewrite copies the last draft's records into a new draft of the same post).
     v1 is a **partial** attestation: still a pass, labelled "partial attestation" on the page, with a limitation
     sentence, and no isolation claim. Any other version, or a mismatch, is "Needs a person to check". Constant-time
     compare. Unknown versions never verify.
  4. The page's environment names and limitation sentences come only from signed v2 runtime facts
     (`environmentLabel`, `whereItRan`): a fact is stated only when every fully attested lab run shares it; runs
     without facts get "the lab did not record where it ran, so nothing is claimed about its isolation"; `k3s-ro`
     stays "read-only against a live Kubernetes cluster" with no output. No "disposable" or "isolated" wording is
     hardcoded.
  5. Git import (`git-import.ts gitLabReportCallback`): each "passed" record is checked with the lab key for that
     post and draft (`importedRecords`). Without a valid attestation it is stored as `needs_human_verification`,
     `lab_verified: false`, reason "Not verified by the Lab: <why>", and a new checksum (its evidence stays readable).
  6. Metric `moks_lab_attestation_failures_total{reason, where}` (where: page render or import), reasons a fixed set
     (`ATTESTATION_FAILURES`).
- **Reproduce button.** Not rebuilt: the post editor's Re-verify (D-291, `ReverifyPanel.tsx`) already re-runs a
  post's blocks in the lab and compares each with its last good output (drift). Its runs are signed v2 from now on.
- **Not changed.** No migration (records are JSON in `seo_drafts.document`), no new setting, no infrastructure change.
  KAN-132 (gVisor or Sysbox runtime class) stays Phase 16: until a runtime class is set, the page names none. Egress
  policy is not attested (the lab manager cannot observe it per run), so the page says nothing about network access.
- **Compatibility.** Posts verified with v1 keep their passes, shown as partial attestation, until their next lab
  run. A new web app with an old agent: v1 attestations (partial). An old web app with the new agent: v2 does not
  verify there (`v !== 1`), so new passes read "Needs a person to check" until the web app is updated; both ship
  in one release.
- **Tests.** seo-agent `tests/test_verification_records.py` (fixture parity with v2 and the frozen v1 fixture;
  tamper matrix: output, mode, command, exit code, runtime, subject, version; record copied to another post; expiry;
  runtime facts; unknown versions) and `test_drafting_and_lab.py` (the endpoint signs output, subject and runtime;
  flow records verify in full for their own draft). Web `tests/verification-summary.test.tsx` (v2 full, v1 partial
  from the Python fixtures, output edited with a recomputed checksum, mode changes, copied record, expiry, wording
  from facts only, rendered "partial attestation", no "disposable") and `tests/editorial-git-import.test.ts`
  (unsigned, other-draft and wrong-key passes stored as Not verified by the Lab; the counter).
- **Rollback.** Revert the PR. The old web app's verifier reads v1 only, so records signed v2 in the meantime show
  "Needs a person to check" (not a pass) until the next lab run after the rollback; v1 records are unchanged.

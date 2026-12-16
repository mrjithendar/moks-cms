## D-408 Lab evidence v3 is signed with a per-run key by the Lab Manager and countersigned by the CMS (KAN-195, KAN-182, 2026-12-16)

- **Why.** Attestation v2 (D-382, KAN-182) is signed with a key derived from the agent token, which the web app also
  holds, and it says nothing about which Job, attempt, node, image or recipe produced a run, or about its captures and
  cleanup. Phase 22 of the Lab plan (KAN-195) asks for evidence bound to all of that, validated against facts the Lab
  Manager saw before signing, with signing material kept away from execution pods, and for readers to see a signed
  result only when the evidence is complete, fresh and unchanged. The owner also asked that the Lab execution
  environment never get the CMS's global signing key.
- **Decision.**
  1. **Two keys, two parties.** The Lab Manager (seo-agent) holds `SEO_LAB_EVIDENCE_KEY` (new, 32+ characters, set
     only on the seo-agent Deployment). It signs each run with a per-run key, HMAC(root, target, Job UID, attempt), so
     a key never covers two runs. The web app holds `LAB_EVIDENCE_COUNTERSIGN_KEY` (new; when unset it is derived from
     `BETTER_AUTH_SECRET`) and countersigns. Neither key is ever put in a Lab Job's spec or environment; a test checks
     the Job the manager builds. Neither side alone can produce a signed result on a reader's page.
  2. **The envelope (v3)** binds: article and draft revision; target (`linux-lab` only when the Job's node is one of
     `SEO_LAB_TARGET_NODES`, else `cluster`); mode and kind (container, kubernetes, gui, emulation, live-read); Job
     name, UID, attempt and node; image and recipe digests; OS and architecture; emulation and emulators; runtime
     class and API-token mount; tool versions; created, finished, signed and expiry times (30 days); per block the
     command digest, exit code, time-out, output digest and length; captures by sha256, type and size with their
     redaction state; and cleanup. No floats, so both languages serialise it the same way (a test pins Python's bytes).
  3. **Validate before signing.** The manager refuses to sign a run that did not start, has no Job UID or image
     digest, ran outside the Lab target when `SEO_LAB_EVIDENCE_REQUIRE_TARGET` is on, has times out of order, output or
     captures over the limits, a capture of a type not allowed, or a secret left in its output. A failed run is signed
     as failed. The refusal is counted (`seo_lab_evidence_total{result="rejected"}`) and the run keeps its v2
     attestation.
  4. **Ingest and countersign** (`POST /internal/seo-agent/lab/evidence`, `src/lib/lab/evidence-ingest.ts`): shape;
     draft exists and the envelope names it and its article; signed within 6 hours, not in the future (5 minutes skew),
     not expired; every capture it names is a media row in `seo/captures` with the same sha256 (R2 upload checked);
     the Lab Manager confirms its own signature (`POST /internal/lab/evidence/verify`, agent token only); replay check
     (one accepted row per Job UID and attempt, by a partial unique index; the same envelope again returns the stored
     row). Accepted rows are countersigned; rejected rows are stored with a fixed reason for the Lab page.
  5. **Readers.** A record that names `lab_evidence_id` gets the level `signed` only when its row is accepted, its
     countersignature verifies, its envelope is unchanged, it is for this article and revision, it has not expired,
     and it has an item for this record's command and block that exited 0 and printed exactly the record's output.
     Otherwise the record is judged by v2/v1 exactly as before, so older partial records still read as partial, and a
     changed instruction (command no longer in the article) is not shown at all. The page states only signed facts;
     an emulated service or CPU is always named as emulated, never as the real cloud service.
  6. **Media.** Captures are recorded with redaction `unchecked` and stay staff-only (`readerMedia` returns only
     checked ones) until a redaction check exists.
  7. **Migration 0120** adds the table `lab_signed_evidence` only; nothing existing changes.
- **Rollback.** `LAB_EVIDENCE_INGEST=off` stops new evidence writes (the route answers 503 and the flow keeps the v2
  attestation); readers keep working and simply show no signed level. Unsetting `SEO_LAB_EVIDENCE_KEY` stops signing.
  `src/db/rollback/0120_lab_signed_evidence.down.sql` drops the table.
- **Not done here.** The live keys, deployment and a redaction check of captures (owner steps); per-target keys beyond
  the per-run derivation; Phase 21 recipe digests (the envelope carries `recipe_digest` when the run reports one).

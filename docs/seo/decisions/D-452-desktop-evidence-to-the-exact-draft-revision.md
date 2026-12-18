## D-452 Evidence from the worker-4 Lab desktop, bound to the exact draft revision (KAN-252, 2026-12-18)

Follows D-444 (the desktop on worker-4 is the only Lab). Reuses D-408 (signed Lab evidence v3), D-430 (the MOKS-Labs
watermark) and the claim pilot's draft revision (KAN-238). Jira: KAN-252.

- **Why.** After D-444 the CMS still reads and checks Lab evidence and watermarks captures, but nothing produced
  them. The owner asked for the smallest path from the desktop to a draft.
- **What.**
  - API key scope `lab:evidence-submit` (Admin → API keys; admins only; a key with it carries no other scope, so a
    key on the desktop can't edit or publish anything).
  - `GET /api/v1/lab/evidence/drafts/{draftId}`: the draft's status and current revision ("sha256:" + SHA-256 of its
    body), nothing of its text.
  - `POST /api/v1/lab/evidence`: one local run (title, start and finish, OS, tools, up to 20 commands with their
    output and exit codes, up to 4 PNG or GIF captures). `src/lib/lab/desktop-evidence.ts`.
- **Checks, in order** (a refusal is stored with its reason and shown on the Lab page and the draft's review page):
  shape (400, nothing stored); credentials in commands, output, title or alt text ("sensitive content", hashes only
  kept); countersign key; draft exists and is open (not published, publishing, rejected or superseded); the revision
  named is the draft's revision now ("revision changed"); replay (run id = Job uid; the same request returns the
  same row, a different one is "replayed"); fresh (finished within 6 hours, not in the future); captures marked
  checked by the operator, not a whole-desktop "Screenshot From …" file, readable, and watermarked with the exact
  "MOKS-Labs" mark, which lab-brand verifies landed. Only the watermarked copy is stored, in `seo/captures`.
  With branding paused or its text changed, nothing is stored ("watermark unavailable").
- **Binding.** The envelope is v3 with target `worker-4-desktop`, mode and source `desktop`, attestation `operator`,
  subject = the article and draft, and `revision.sha256` = the revision it was run for. It is countersigned by the CMS
  like Lab Manager evidence. A reader's check (`checkSignedEvidence`) accepts desktop evidence only when the caller
  passes the draft's current revision and it matches ("for another revision" otherwise). Public pages pass none, so
  desktop evidence never shows as verification on a published article. The draft's review page shows each run as
  "For this revision", "Stale", "Refused" or "Integrity check failed".
- **Not changed.** No migration (the D-408 table holds it). Nothing writes into the draft, its verification records
  or the article. The retired Lab Job, browser pool and vCluster paths stay off (`SEO_LAB_DISPATCH_PAUSED=1`). The
  global attestation signing key is not involved: the desktop holds an API key only.
- **Desktop side.** A small submit script in the desktop image is a separate k8s-deployments PR for the owner's review
  (D-444: desktop changes are reviewed by the owner).
- **Dry run (authorized environment).** Admin creates a key with only `lab:evidence-submit`; on the desktop, run a
  harmless command (`python3 -c 'print(42)'`), take a capture of the terminal window only, GET the draft's revision
  for an unpublished draft, POST the run, then open the draft's review page: "Lab desktop evidence" shows the run as
  "For this revision". Edit the draft body: it shows "Stale".
- **Clean-up.** Revoke the key (Admin → API keys). Evidence rows and captures are kept as history; to remove a dry
  run's: `delete from lab_signed_evidence where job_uid = 'desktop:<run id>'` and delete its captures in the media
  library.
- **Rollback.** `LAB_EVIDENCE_INGEST=off` (the route answers 503 and stores nothing), or revoke the key, or revert the
  PR. Existing evidence is unaffected.

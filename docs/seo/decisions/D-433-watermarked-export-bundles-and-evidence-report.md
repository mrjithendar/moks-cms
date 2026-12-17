## D-433 Watermarked export bundles and a downloadable evidence report for Lab publications (KAN-216, KAN-215, 2026-12-17)

- **Why.** The watermark requirements update of 2026-12-17 asks that every published piece of Lab visual evidence,
  including downloadable evidence reports and GitHub visual evidence, carries the MOKS-Labs mark, that private
  originals never become public, that "Verified by MOKS-Labs" shows only when signed evidence verification succeeds,
  and that a stale or broken copy can be regenerated from the original. D-421 (Phase 37) built the public-safe bundle
  and checked that each evidence link answered with the recorded size and sha256, but it did not check the branding
  version, the revision, whether the link pointed at a branded copy at all, or what the bundle's text links to.
- **Decision.**
  1. **The bundle links only approved MOKS-Labs branded copies.** `checkBundle` scans every file for links and
     embedded media. A media file or Lab media address that is not one of the run's approved branded copies fails
     (`unapproved_media`); an admin, internal, branding callback or master path fails (`private_link`), as does a
     signed or tokenised address; embedded `data:` images, video or audio fail (`embedded_media`). Source code,
     raw logs and numbers are carried as they are: nothing in them is rewritten or marked.
  2. **Each evidence item is checked against the current branding and revision.** `evidenceFor` refuses an asset
     that is no longer approved but still has a published copy (`unapproved_evidence`), a chart drawn from another
     summary or an asset from another source digest (`stale_revision`), a copy made with an older branding version
     (`stale_evidence`), a copy whose bytes or key equal the master's (`private_link`), and storage that holds other
     bytes than recorded (`tampered_evidence`). The bundle lists, per item, the branded copy's sha256 and the
     original's sha256 separately; originals stay private.
  3. **Regeneration from the original.** A blocked bundle returns `regenerate`: one entry per failed item with the
     action (`rebrand`, `render_again` or `approve_again`). Rebranding uses the existing D-430/D-432 path from the
     private master; once storage holds the new copy, preparing again makes a new bundle and supersedes the blocked
     one, without a second pull request.
  4. **"Verified by MOKS-Labs".** Only run evidence that passes signed verification may carry it. Experiment runs
     have no countersigned evidence yet (D-408 covers article code examples), so bundles and reports say "Not
     verified by signed Lab evidence" and the scanner refuses any file that claims the badge.
  5. **Downloadable evidence report.** `GET /api/admin/lab/experiments/<id>/publication?report=<publication id>`
     returns one self-contained HTML file (`lab-evidence-report/v1`, at most 40 MiB) with the mark in its header
     and footer. Stills are embedded from their private `export` derivative only after it is checked (same master
     and branding digest as the published copy, bytes match the recorded sha256, not the master's bytes);
     recordings and clips link their published branded copy. Strict CSP and `sandbox`, served as an attachment,
     not cached, not indexed. A failed check returns 409 with the list to regenerate and is audit-logged.
- **Tests.** `tests/lab-publication.test.ts`: links only approved branded copies, never private, signed or embedded
  media, no unearned badge; broken, tampered, stale, private and unapproved evidence blocked with the regeneration
  list; a retry from the same evidence supersedes the blocked bundle; the report embeds only branded export copies,
  is refused when one fails its check, and the route serves it with its headers.
- **Open.** Not deployed. No migration. Signed run evidence (and so the badge on Lab bundles) needs a separate
  countersigning step that the roadmap does not add here. Hook for Phases 39 to 45: any later feature that ships Lab
  visuals goes through `evidenceFor` and the D-430/D-432 derivatives.

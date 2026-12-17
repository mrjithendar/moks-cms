## D-420 Lab experiment media: captured on the Job's own display, checked before storage, charts only from validated summaries (KAN-215, Phase 36, 2026-12-17)

- **Why.** Phase 36 of the Lab plan (KAN-188): an experiment's write-up needs screenshots, terminal output, short
  recordings, charts, clips and GIFs. They must come from the run itself (never a stand-in or a generated picture),
  never show the owner's own desktop or a credential, and a chart must show exactly what the validated measurements
  say.
- **What existed.** The recipe runner (`seo-agent/app/execution/lab_recipe_runner.py`) already ran GUI steps on the
  Job's own Xvfb (`lab_probes.virtual_display`, displays `:90` and up) or headless, and listed each screenshot and
  output with its sha256 in the run's evidence. Phase 35 (D-419) stores immutable raw benchmark records and versioned
  summaries. Nothing kept media, checked it or drew charts. The GUI image (`seo-agent/lab/gui`) pins every dependency
  and has no FFmpeg.
- **Decision.**
  1. **Capture happens during execution, in the Job.** Screenshots and recordings are taken by the recipe runner on
     the Job's own Xvfb (`:90` to `:139`, session `lab-job`) or a headless browser. Each run's evidence now records the
     display (`display_record`), and each screenshot carries its page text (`*.text.txt`, from `browser-steps.mjs`)
     so it can be checked for sensitive details. The owner's displays (`:0` GNOME, `:10` and up xrdp), home folder,
     SSH and RDP stay outside, as the Lab architecture requires; a capture from any other display or session, or one
     that does not say where it came from, is refused.
  2. **Offline processing after cleanup.** `seo-agent/app/execution/lab_media.py` builds a capture manifest from the
     evidence (`manifest`) and renders clips and GIFs from a recording with a bounded FFmpeg job (`render`): fixed
     argument list, no network input, no audio, at most 30 s / 15 fps / 1280 px for a clip and 10 s / 10 fps / 800 px
     for a GIF, an output size cap, a wall-clock timeout that kills the process group, and a check that the recording
     is unchanged. A failed render is reported as failed and changes nothing else.
  3. **Stored as evidence** (migration `0130_lab_media.sql`, `lab_media_asset`): experiment, run, kind (`chart |
     screenshot | terminal | recording | clip | gif`), origin (`captured` for the three capture kinds, `rendered` for
     the rest; no other origin exists, so no AI-made substitute can be recorded), revision, source data (recipe and
     step, the runner's artefact name and sha256, display, source digest, FFmpeg job), chart input, sha256, size, type,
     alt text, caption, safety findings, redaction count, capture or render time, retention, status
     (`pending_review | approved | quarantined | failed | retired`), approver and quarantine details. The bytes are
     kept in the row until approved; a capture's bytes must equal the artefact the runner hashed.
  4. **Checks before storage** (`media/safety.ts`, `lab-media/v1`): type by magic bytes, size per kind, SVG with no
     script, handler, embedded document, outside reference or entity; terminal text redacted (keys, tokens, JWTs,
     bearer and basic credentials, URL credentials, password assignments, email addresses, home folders) and drawn as
     a fixed 120 x 60 SVG; screenshot page text scanned for the same and blocked if it matches. Pixels are never
     edited: an unsafe screenshot, recording or render is recorded as quarantined without its bytes, with a 30-day hold.
  5. **Charts only from validated summaries** (`media/charts.ts`). A chart is drawn from a `valid` summary whose raw
     digest matches its raw set; every plotted value and sample count is recomputed from the raw records with an
     independent quantile and mean, and any difference over 0.01 of the unit refuses the chart. The SVG is
     deterministic, with title, description, unit axis, `n=` under each bar, "n/r" where a statistic was not reported,
     95 % whiskers where given, and a caption naming the run, summary and analysis version. Alt text lists every value.
  6. **Review and R2.** Only an owner approval copies an asset to R2 (`jithendar/www/media/lab/<experiment>/<id>.<ext>`,
     no-store); approval rechecks the bytes, requires alt text and caption, and for a chart that its summary is still
     valid. Quarantine removes the R2 copy and keeps the source data. Retention: charts 730 days, screenshots and
     terminal 365, clips and GIFs 180, recordings 90; `expireMedia` clears bytes and R2 copies after that.
- **Rollback.** Switch generation off (`LAB_MEDIA=off`, or leave the kind out of `LAB_MEDIA_KINDS`), quarantine the
  unsafe assets, and regenerate after review from the preserved source data (`regenerate` draws a chart again from
  the current valid summary of the same raw set and retires the old asset). The down migration refuses while any
  asset exists.
- **API** (admin): `GET /api/admin/lab/experiments/:id/media`; `POST` with `action` `capture`, `render`, `chart`,
  `approve`, `quarantine` or `regenerate`; `GET .../media/:assetId` returns the bytes with a sandbox CSP, nosniff and
  no-store.
- **Tests.** `tests/lab-media.test.ts` (synthetic secrets, personal and missing displays, oversized and wrong-type
  files, SVG script, chart against the Phase 35 fixture and a tampered summary, approve, quarantine, regenerate, kill
  switch, routes, migration) and `seo-agent/tests/test_lab_media.py` (display record, manifest, bounded FFmpeg
  arguments, missing FFmpeg, failed and timed-out encoding, size cap, a real GIF where FFmpeg is installed).
- **Open.** (Updated with D-421.) FFmpeg `7:6.1.1-3ubuntu5` (Ubuntu noble) is now pinned in the GUI image, and the
  image workflow renders a clip and a GIF from a real recording made in the image. The Lab Manager now posts captures
  and renders to the CMS: `POST /internal/seo-agent/lab/experiments/:id/media` (callback token, 31 MB body limit)
  records them through the same checks as the admin route, as "Lab Manager (seo-agent)"; `LabManager.send_media`
  and `python -m app.execution.lab_media upload` send a run's manifest, render clips and GIFs only from recordings
  that were not blocked, and keep going when one item fails. Still open: nothing yet calls `send_media`
  automatically after a GUI recipe Job finishes; no capture has been taken on linux-lab and nothing has been copied
  to R2.

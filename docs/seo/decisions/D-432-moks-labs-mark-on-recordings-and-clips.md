## D-432 MOKS-Labs mark on Lab recordings and clips through one bounded FFmpeg pass (KAN-194, KAN-215, 2026-12-17)

- **Why.** The watermark requirements update of 2026-12-17 covers screen recordings, clips and animated GIFs as well
  as stills, through one central pipeline that reuses Sharp and FFmpeg. D-430 branded stills, SVG charts and GIFs
  with Sharp in the CMS and refused to publish clips and recordings until they had branded copies. The CMS has no
  FFmpeg; the Lab GUI image pins one (KAN-215, D-420).
- **Decision.**
  1. **The CMS stays the one owner of the branding.** For each public motion variant (`article`, at most 1280 px
     wide, and `download`, full size; both even sizes) it draws the mark PNG with the same engine as for stills,
     places it with the same rules (a corner clear of protected areas, or a band added to the frame so the mark
     never covers technical content) and picks the tone from poster frames the Lab Manager sends.
  2. **The Lab Manager's FFmpeg pass** (`seo-agent/app/execution/lab_brand_motion.py`, standard library only, in the
     Lab GUI image next to `lab_media.py`): reads the private master over the internal callback and checks its
     sha256, sends first and last frames as posters, then per variant runs one FFmpeg command with a fixed argument
     list: scale, optional band, overlay of the CMS's mark, no audio, no metadata or chapters, a size and a wall
     clock limit. The master is never changed.
  3. **Every frame is checked** before anything is sent back: the frame count must equal the master's, FFmpeg's blend
     in difference mode against the master's own scale and band must stay within the encoder's noise on every
     16 px tile away from the mark, and must show the mark under it. A small drawing anywhere else fails the copy.
     Output with any metadata tag left also fails.
  4. **The CMS checks again** (`registerBrandedMotion`): current master and branding, the mark's bytes drawn again in
     the stated tone, its place and band, frame size, the file's media checks, not the master's own bytes, every
     frame checked. A refused or failed copy is stored as `failed` with the reason (three failures stop the retries
     for that master and branding). An accepted copy is `ready`, never published here.
  5. **Approval publishes** only when every motion variant has a branded copy, from those copies, as for stills.
     New branding makes the old copies stale and the pass lists the recording again; rebranding goes through the
     reviewer as before. Paused video branding lists nothing and refuses specs, so nothing unbranded goes public.
  6. **Callback** `POST /internal/seo-agent/lab/media/brand` with actions `pending`, `master`, `spec`, `branded`;
     the seo-agent client is `HttpWebApp.lab_media_brand`. The pass runs after every `lab_media upload` where FFmpeg
     is present, and on its own as `python3 -m app.execution.lab_brand_motion brand`.
- **Tests.** `seo-agent/tests/test_lab_brand_motion.py` with a real FFmpeg (CI installs it; required there): branded on
  every frame with and without a band, master unchanged, metadata stripped, a small drawing outside the mark refused,
  an unmarked copy and lost frames refused, a bad mark refused, the pass end to end, a bad master never branded.
  `tests/lab-media.test.ts` (the CMS side: refusals, retry limit, approval only with every copy, new and paused
  branding). The Lab GUI image workflow brands a real browser recording in the pinned image.
- **Open.** Not deployed. Nothing runs the standalone pass on a schedule yet; it runs after each upload.

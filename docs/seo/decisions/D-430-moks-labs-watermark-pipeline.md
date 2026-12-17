## D-430 MOKS-Labs watermark pipeline: one engine, private masters, branded public copies (KAN-195, KAN-215, KAN-216, 2026-12-17)

- **Why.** The owner's requirements update of 2026-12-17 (KAN-194, 195, 197, 215, 216): every piece of Lab visual
  evidence that is published carries a ">_ MOKS-Labs" mark, from one central pipeline, while the sanitised originals
  stay private, each with its own checksum, and the mark never covers technical information. No new roadmap phases:
  the work is folded into the existing phases as follow-ups.
- **What existed.** Phase 36 (D-420) kept masters in `lab_media_asset.body` but published the approved original itself
  to `jithendar/www/media/lab/<experiment>/<asset>.<ext>`. Phase 37 (D-421) linked those originals from bundles.
  Sharp 0.35 was already a dependency; the runtime image had no fonts.
- **Decision.**
  1. **One engine** (`src/lib/lab-brand/`): `settings.ts` (versioned settings, digest `moks-labs-brand/v1`, logo
     sanitiser), `mark.ts` (Inter SemiBold, adaptive light/dark plate, size from the frame), `place.ts` (preferred
     corner, then the other corners, then a band outside the content; protected areas are never covered),
     `pixels.ts` (pixel checks), `derive.ts` (stills, SVG rasterised, animated GIFs frame by frame) and `service.ts`
     (settings versions, preview, derivatives, publish, retire). Video and recordings use the same mark drawn here
     and an FFmpeg overlay in the Lab Manager (follow-up, KAN-215).
  2. **Defaults.** Text ">_ MOKS-Labs", bottom-right, 45% opacity, Inter SemiBold, adaptive tone, responsive size,
     attribution "jithendar.com" available but off.
  3. **Masters never leave the CMS.** Approval brands the asset and publishes only the derivatives (`article` 1600 px,
     `preview` 800, `thumbnail` 320, `download` full size) to
     `jithendar/www/media/lab/<experiment>/<asset>/<variant>-<sha16>.<ext>`. `export` is kept private for bundles.
     `lab_media_asset.r2_key` now points at the article copy.
  4. **Checksums.** Each derivative stores its own sha256 and the master's (`master_sha256`); a derivative equal to
     its master is refused by the database. Bundles list both.
  5. **No double marks.** Derivatives are always drawn from the master; one live derivative per asset, variant,
     branding digest and master (unique index); a file whose hash is a known derivative is refused as a new capture
     or render.
  6. **Technical content stays readable.** Charts and captures can name protected areas; placement avoids them and
     every output is checked pixel by pixel: outside the mark it must equal the resized master exactly (GIFs within
     encoder tolerance on every frame). A failed check publishes nothing.
  7. **Settings** are versioned (`lab_brand_settings`), admin only, audited; saving changes no published copy.
     `rebrand` regenerates an approved asset from its master and publishes before retiring the old copies.
  8. **Clips and recordings** cannot be approved until the FFmpeg overlay sends their branded copy back, so no
     unbranded video is published.
  9. **"Verified by MOKS-Labs"** shows in "How we tested" only when every evidence record passed and verified at the
     signed level (Lab Manager signature and CMS countersignature, D-408); it is never shown otherwise.
  10. **Unchanged:** source code, raw logs, raw benchmark records and numbers are never watermarked.
- **Storage.** Migration `0139_lab_brand.sql` (`lab_brand_settings`, `lab_media_derivative`); rollback refuses while
  derivatives exist. Fonts are bundled under `src/lib/lab-brand/fonts/` (OFL / Bitstream Vera licences) with a
  fontconfig file; the Dockerfile copies them and sets `FONTCONFIG_FILE`.
- **API** (admin): `GET/POST /api/admin/lab/brand` (`save`, `rollback`, `preview`); media route `rebrand`.
- **Rollback.** Set `enabled: false` (or one `apply` switch off): nothing new is published, approval of that kind is
  refused, the masters stay private. Rolling settings back re-activates an earlier version as a new one.
- **Tests.** `tests/lab-brand.test.ts` (every still media kind and variant, GIF frames, SVG, tone, scaling, placement,
  protected areas, logos), `tests/lab-media.test.ts` (approval, rebrand, retire on quarantine, paused, clips, route),
  `tests/lab-publication.test.ts` (bundle links branded copies), `tests/lab-signed-evidence.test.ts` (badge).
- **Open.** Admin settings section with live preview (KAN-197); FFmpeg overlay for clips and recordings (KAN-215,
  KAN-194); bundle export of the private `export` variant (KAN-216). Not deployed.

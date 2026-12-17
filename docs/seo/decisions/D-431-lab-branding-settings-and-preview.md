## D-431 MOKS-Labs branding settings with live preview in the Lab settings section (KAN-197, 2026-12-17)

- **Why.** The watermark requirements update of 2026-12-17 asks for configurable branding settings and a live preview
  inside the existing Lab administration page, not a new page or phase.
- **What existed.** D-430 added versioned branding settings and the admin API `/api/admin/lab/brand` (save, rollback,
  preview). Settings → AI & SEO → Lab (KAN-197, D-409) shows the Lab's live state in expandable sections.
- **Decision.**
  1. A new expandable section "MOKS-Labs branding" in the Lab settings section (`lab-brand.tsx`,
     `LabBrandActions.tsx`): on or paused, text, terminal icon, position, opacity, size, margin, backing plate,
     optional website attribution, optional logo (SVG without scripts or links, or PNG with transparency; checked on
     the server), and which media kinds it applies to.
  2. **Live preview** on four synthetic frames (light and dark, desktop and phone), drawn by the same engine that
     brands real evidence, refreshed as settings change. The phone frame has a protected band, so the preview shows
     the mark keeping clear of technical content. Previews never use real evidence and save nothing.
  3. **Versions** are listed with who saved them, when and the note; any earlier version can be made active again
     (as a new version). "Reset to defaults" fills the form with the defaults; nothing is saved until "Save".
  4. Admin only (the settings page and the API are), audit-logged. Saving changes no published copy.
- **Tests.** `tests/lab-brand-settings-section.test.tsx` (defaults, preview frames, versions and rollback, paused,
  unreadable settings); the API in `tests/lab-media.test.ts`.
- **Open.** Not deployed.

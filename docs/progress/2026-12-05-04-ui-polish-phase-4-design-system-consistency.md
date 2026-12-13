## UI polish, phase 4: design-system consistency (2026-12-05)

- **Why.** Phase 4 of the UI/UX review: status colours hand-tuned in every file, states drawn several ways, help text
  with "Not set." run on, raw units in forms, and small admin details.
- **What changed.**
  - Status tokens (`app/theme-tokens.css`): `danger` / `success` / `warning` / `info`, each with `text-`, `-strong`,
    `-soft`, `-muted` and `-line`, light and dark. A codemod replaced 458 exact light + `dark:` pairs (916 classes in
    127 files) with them; only pairs in the same static class string were touched, so a conditional's branches were
    never mixed. Raw red/amber/emerald/sky status classes: about 1,270 → 291 (one-off hovers, dots, solid fills).
    `docs/DESIGN_SYSTEM.md` documents the tokens.
  - `StatusPill` (`components/admin/ui.tsx`): `STATUS_TONE` maps all 47 states to seven fixed tones (`PILL_TONES`,
    from the tokens); unknown states stay neutral as before. The SEO `Badge` tones use the tokens too.
  - Runtime settings (`components/admin/RuntimeSettings.tsx`, `runtime-status.ts`): a group with nothing set says
    "Using defaults" unless it needs a key ("Not configured"); where a value comes from is its own line under the
    help ("Using the default.", "No key stored.") instead of "Not set." appended to it.
  - Readable units (`lib/setting-units.ts`, `Field.scale`): profile pictures' largest upload in MB, the image timeout
    in seconds, the video timeout in minutes; entered and shown in that unit, checked and stored in the variable's
    own (bytes, milliseconds), so saved values and deployment variables are unchanged.
  - "Turn OFF this site's own media library (R2)" is now "Offer this site's own media library (R2) as a destination",
    ticked by default (`Field.invert`; the variable is still `VIDEO_DEST_R2_DISABLED`).
  - Backups: the hour hint follows the saved hour in the site's time zone ("21:00 UTC is 02:30 GMT+5:30
    (Asia/Kolkata), the next day") instead of a fixed "21 UTC = 02:30 IST"; the bucket card's buttons are "Save and
    test" first and "Save without testing", with the reason beside them while storage is not set up; a switched-off
    bucket shows "Off", not "Read".
  - Invoices settings: "Before you send" says "below" instead of linking to the page it is on.
  - Admin bar: the initials avatar has its own colours on the always-dark bar (6.7:1).
- **Not changed.** One layout for Editorial calendar → Settings and Admin → Settings: D-166 and D-169 keep the two
  workspaces separate on purpose; both already use the vertical list. A decision for the owner, not polish.
- **Tests.** `tests/ui-polish.test.ts` (units, group states and sources, pill tones without raw colours, the UTC hour
  hint); `tests/security-admin.test.ts` (avatar size in MB, the inverted checkbox stores and clears the switch).
- **Commands.** `npx tsc --noEmit`: pass. `npm run lint`: 0 errors (the 6 warnings in `src/lib/reports/`). `npm test`:
  194 files, 2161 passed, 1 skipped. `next build`: pass. Screenshots (light and dark, signed in): Users & access → Profile pictures,
  Storage → Video destinations, System → Backups, Billing & payments, Integrations, the admin bar.

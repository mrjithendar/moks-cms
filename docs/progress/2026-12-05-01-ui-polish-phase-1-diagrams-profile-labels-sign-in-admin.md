## UI polish, phase 1: diagrams, profile labels, Sign in, admin directions (2026-12-05)

- **Why.** A UI/UX review of the live site and every Admin settings group (screenshots at 1440 px and on a Pixel 7)
  found small, low-risk defects; this is the first of five phases.
- **What changed.**
  - Diagrams: new `src/lib/mermaid-theme.ts` (the brand and neutral tokens as hex, Mermaid's `base` theme, the page's
    own font); `components/MermaidBlock.tsx` uses it instead of Mermaid's `default` / `dark` themes (lavender boxes,
    yellow groups, Trebuchet MS).
  - Profile links: new `src/lib/social-label.ts` (GitHub, LinkedIn, X …; other hosts as the bare host), used by the
    home page's editor card (was "Github", "Linkedin" from the host name) and the author page (was "github.com").
  - Header: the signed-out "Sign in" is an outlined control (`components/AccountMenu.tsx`), no longer a filled accent
    button competing with the page's calls to action.
  - Admin directions that named old places: Razorpay and Cal.com are in Settings → Integrations (not "Payments &
    bookings"; `sections/invoices.tsx`, `admin/payments`, `admin/bookings`, `admin/invoices/parts.tsx`); the bucket is
    Settings → Integrations → Cloudflare R2 / Amazon S3 (not "Media & storage"; `parts.tsx`, `sections/backups.tsx`);
    Invoices is Settings → Billing & payments → Invoices; Email's test message links to Integrations → Email delivery
    (there is no "Provider section" since D-169).
  - Backups' schedule form is two columns (was four from `xl`, which cut "Off (manual only)" and "The whole site
    (database + files)").
  - A group whose only section draws the group's heading (Python practice) shows its "Connections used here" card
    after the section, so the page opens with its title (`settings/[category]/page.tsx`).
- **Not changed (needs the owner).** The header's "Blog" button duplicates "Articles": it is Appearance → Header →
  button, a published design setting in the database (off by default), so it is switched off there, not in code.
- **Tests.** New `tests/ui-polish.test.ts` (labels; the Mermaid config: base theme, strict security, font, both
  palettes, hex only).
- **Commands.** `npx tsc --noEmit`: pass. eslint on the changed files: pass. `npm test`: 191 files, 2137 passed, 1
  skipped. `next build` (SITE_DIR=../jithendar.com): pass (the 24 "runtime settings read failed" warnings are the same
  as before: no database during the build).
- **Checked in Chrome** (production build, seeded PGlite): header signed out at 1440 px light and dark and on a Pixel 7;
  the backup selects fit (377 px, nothing hidden); Python practice opens with its heading; Billing & payments, Email,
  System, Payments, Bookings and Invoices show the new directions and none of the old. The diagram theme was checked by
  rendering a real diagram (the Kiali article's) with the old and the new configuration: Inter, brand blue / navy.
  The author page and the editor card could not be rendered locally (no published articles in a local database); their
  labels are covered by the unit test.

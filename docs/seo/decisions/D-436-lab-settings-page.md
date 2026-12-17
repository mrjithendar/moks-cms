## D-436 Lab settings get a page of their own in the admin menu (KAN-188, 2026-12-17)

- **Why.** D-435 put the Lab switches, limits and publishing under AI & SEO's "AI configuration" heading, at the
  bottom of the long AI settings page, with no entry in the admin menu. The owner could not find them.
- **Decision.** A new AI & SEO heading, "MOKS-Labs" (subgroup `lab`), with a page of its own (D-317):
  Lab settings, `/admin/settings/ai-seo/lab`. It holds Lab switches, Lab learning and cost limits, Experiment code
  publishing and the read-only Lab section (which also draws the MOKS-Labs branding, D-431). The admin menu lists it
  under AI & automation → AI settings → Lab settings. Old addresses (`/admin/settings/ai-seo?section=lab-switches`
  and the like) open the new page at the section.
- **Unchanged.** The forms, stores and secrets (Integrations) are the same as in D-435.
- **Tests.** `tests/admin-submenus-ai.test.tsx`, `tests/settings-area.test.tsx`, `tests/lab-settings.test.tsx`.

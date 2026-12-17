## MOKS-Labs branding settings with live preview in the Lab settings section (D-431, KAN-197 follow-up, 2026-12-17)

- `src/app/admin/settings/sections/lab-brand.tsx` (new), `LabBrandActions.tsx` (new); `lab.tsx` shows the section.
- Live previews on light and dark, desktop and phone frames through `/api/admin/lab/brand`; versions with rollback.
- Tests: `tests/lab-brand-settings-section.test.tsx` (new).
- Not deployed. No manual steps.

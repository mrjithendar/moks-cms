## Admin on a phone: tables as cards, sticky menu bar, compact stats, confirmations (D-331, 2026-12-15)

UI plan phase 1a. Files: `src/components/admin/ui.tsx` (Table `data-stack`, Stat `data-stat`, StatusPill `label`,
muted text), new `src/components/admin/TableLabels.tsx` and `src/components/admin/ConfirmForm.tsx`,
`src/app/admin/layout.tsx` (mounts TableLabels), `src/components/admin/AdminNav.tsx` (sticky bar with the current
page, 44px rows on phones), `src/app/globals.css` (phone rules), `src/app/admin/page.tsx`,
`src/app/admin/crewai/page.tsx`, `src/components/seo/ui.tsx`, and the tags, categories, messages, bookings, users,
API keys and payments pages (confirm before removing). `src/app/admin/(growth)/models/page.tsx` shows "Not measured
yet" for the unmeasured A/B rate.

Checks: lint, typecheck, tests, build and docs:check run locally before the PR. No migration, no setting.

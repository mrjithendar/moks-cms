## D-316 Administration sub-items: each entry's own pages drawn under it (owner's request, 2026-12-15)

- **Why.** After D-315 gave the Calendar sub-items, the owner asked for sub-menus across the whole admin, planned first
  and then built in one pull request. Administration was the longest group: nineteen links in one flat list.
- **Menu.** Appearance stays a single entry (its sections are the editor's select). The rest are grouped under the
  entry they belong to (`parent` in `src/lib/admin-menu.ts`), drawn indented and always shown:
  - Users & access → Profile, API keys, Privacy
  - Payments → Invoices
  - Backup & restore → Export & import
  - System health → Audit logs, Cache, Sync, Database
  - Python practice → Problems (`/admin/practice/problems`), Roles & topics (`/admin/practice/catalog`)
  - Settings (`/admin/settings/general`) → Integrations, Notifications, Security
- **New entries.** Problems and Roles & topics existed and were reached only from links on Python practice. They are
  now menu entries in `src/app/admin/layout.tsx`, shown to everyone who sees Python practice; the pages keep their own
  role check (admins and authors).
- **Unchanged.** No page moved, no address changed, no redirect, no role change. A sub-entry whose parent a person
  cannot see stands on its own (an author's Profile and API keys).
- **General rule.** The menu file's header now states the rule for every group: an entry's own pages are entries of
  their own, one level deep, right after their parent (D-315 for the Calendar, D-316 to D-320 for the groups).
- **No** migration, setting or deployment change.

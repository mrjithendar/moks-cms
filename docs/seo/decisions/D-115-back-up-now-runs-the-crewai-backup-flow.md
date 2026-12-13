## D-115 Back up now runs the CrewAI backup flow (owner request 2026-11-29)

- **What.** On a site with the SEO agent, Admin → Backups → Back up now starts `backup_flow` and opens its run page
  (`src/lib/backup/manual.ts`), as Hybrid RAG's Reindex all posts does (D-107). The web app still makes, verifies and
  stores the archive (D-108): the flow asks for it, follows it and reports it. Without the agent the button queues the
  backup as before.
- **Unlike D-107, a direct fallback.** When the agent is set up but does not start the flow (unreachable, switched off,
  an error), the backup is queued directly and the page says why. A backup is wanted most when something is broken.
- **Who.** The history names the admin and records the backup as manual, so it does not stand in for a scheduled one.
- **Not changed.** Verify, restore, download and the built-in schedule do not use CrewAI.

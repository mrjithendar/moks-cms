## Backups start over MCP, and a release no longer cuts a running backup (D-375, 2026-12-16)

- Root cause of the lost backup of 2026-12-15/16: each release stopped the worker mid-backup (30 s grace, Next exits
  on SIGTERM), so the 3 attempts were used up by three releases. The worker now finishes the job it holds before it
  exits when its Deployment sets `NEXT_MANUAL_SIG_HANDLE` (jithendar.com: worker only, grace 1800 s).
- Admin MCP: `start_backup` (cms:write, Back up now in the admin's name, one at a time, 3 an hour), `list_backups`,
  `get_backup` (cms:read). Restore, verify, cancel and delete stay in the admin.
- No migration. Manual step: the jithendar.com worker Deployment change. Rollback: revert both.

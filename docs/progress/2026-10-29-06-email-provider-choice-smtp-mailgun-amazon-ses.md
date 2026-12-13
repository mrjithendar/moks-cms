## Email provider choice: SMTP, Mailgun, Amazon SES (2026-10-29, owner request)

**What changed**
- Admin → Storage & email → Email: one selector (Disabled / SMTP / Mailgun / Amazon SES); only the selected provider's fields are shown and submitted; the others' settings are kept; no failover (`docs/EMAIL.md`).
- `src/lib/mail.ts`: versioned settings (old SES-only settings read as SES), per-provider validation with field errors, encrypted secrets never returned (empty field keeps the stored one), SES with the server's AWS credentials (SDK default chain) or stored keys incl. temporary keys + session token, Mailgun HTTP API (US/EU) without a new dependency, SMTP with TLS/STARTTLS only, reply-to, "configured" vs "tested", explicit test email to a typed address, secrets redacted from errors/logs/audit, `SMTP_URL` fallback only until an admin saves a choice (and only when it is a valid smtp(s) URL). All transactional email (verification, reset, contact) goes through it. System status reports the active provider without sending.
- Fixed during browser checks: React's automatic form reset after an action cleared typed values on validation errors and reset the provider select (next save turned email off); forms now submit without the reset. All missing-field errors are reported at once.

**Files**: `src/lib/mail.ts`, `src/lib/health.ts`, `src/app/admin/storage/{page,EmailSettings}.tsx`, `src/app/admin/storage/email-actions.ts`, `src/components/admin/ui.tsx`, `tests/mail.test.ts`, `docs/EMAIL.md`, `docs/DEPLOYMENT.md`, `.env.example`.

**Commands**: lint pass; typecheck pass; vitest 36 files / 355 tests pass; production build pass; browser checks (1440px, 390px) 10/10 pass.

**Manual steps**: choose and configure a provider in the admin, then Send test email. Provider-console and DNS steps: `docs/EMAIL.md`. No live provider was tested (no credentials).

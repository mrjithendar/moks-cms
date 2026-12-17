## Claim verification pilot (D-445, KAN-238, 2026-12-17)

- Web: switch `CLAIM_VERIFICATION_PILOT` (default off), migration 0143 with rollback, review-page panel, callbacks,
  publication hold `claim_pilot`. seo-agent: `claim_verification_flow`, verify-step hook, `RagClient.verify_claims`,
  `app/claim_pilot_eval.py`. Docs: `docs/seo/CLAIM_VERIFICATION_PILOT.md`.
- Commands: `npx vitest run` (kan238 14 passed; full suite green), `npm run typecheck`, `npm run lint`;
  `cd seo-agent && uv run --frozen ruff check app tests && uv run --frozen mypy app && uv run --frozen pytest -q`.
- Open: the live pilot and the evaluation report need the owner's yes to switch on `CLAIM_VERIFICATION_ENABLED`
  (moks-rag) and `CLAIM_VERIFICATION_PILOT` (here). moks-rag's access policy must give `moks-seo-agent` the verify
  right when the agent uses its own service token.

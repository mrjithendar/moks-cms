## AI visibility books the approved unit cost when LiteLLM reports none (D-442, KAN-188 item 43, 2026-12-17)

- `src/lib/seo-intel/ai-visibility.ts`: unknown answer cost booked at the approved unit cost against the budget.
- Commands: `npx vitest run tests/seo-ai-visibility.test.ts tests/seo-ai-geo.test.ts` (34 passed; the new case fails
  on master).
- Open: none for this change. Paid collection still needs the owner's approved budget.

## Admin redesign clean-up: every model choice picks from LiteLLM's list (Phase 8, 2026-12-15)

- The Phase 1 plan listed model choices as a duplicate: pages should only pick a named model from the central LiteLLM
  list (D-110: which provider and model answer is set in LiteLLM, never in moks-cms). Crews, custom crews, writing
  profiles and content flows already did; two places still took a typed model name.
- The alt text vision model (runtime setting `MEDIA_ALT_TEXT_MODEL`, Editorial Settings → Images → AI alt text) and the
  four AI visibility aliases (Editorial Settings → AI & drafts) are now selects of the aliases LiteLLM lists
  (`AliasPicker`; `alias: true` on the runtime field, `ALIAS_FIELDS` in `settings-meta.ts`). A saved alias LiteLLM no
  longer lists is kept and marked "(not listed by LiteLLM)". The runtime form posts the value from a hidden input
  (`AliasField`), so saving before the list loads keeps it.
- No model keys or provider settings in moks-cms. Saved values, validation and storage are unchanged: no migration.
  Tests: `tests/model-choices-litellm.test.tsx`. Manual step after merge: none.

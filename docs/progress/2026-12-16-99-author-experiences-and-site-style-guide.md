## Approved author experiences and a style guide per site (D-388, KAN-168, 2026-12-16)

- New `author_experience` table and `author_profile.expertise`, `writing_preferences` (migration 0113, rollback included).
- An AI draft's "we ran this in production" needs a matching approved experience, lab result or author notes; an
  experience at another organisation than the claim names does not count. Revoked or expired ones stop counting.
- The writer gets the author's relevant experiences, expertise and writing preferences; the style guide is read from
  the site's `config/style-guide.md` with the old constant as fallback.
- Author profile: Areas of expertise, Writing preferences and an Approved experiences section. Gauge
  `moks_editorial_first_hand_claims{support}`.
- Tests: `tests/author-experience.test.ts`, `seo-agent/tests/test_author_experience.py`.

## D-388 Approved author experiences back first-person claims; the style guide is a site file (KAN-168, 2026-12-16)

- **Why.** Enterprise hardening requirement 13 (Jira KAN-168, epic KAN-158). An AI draft could say "we ran this in
  production" with nothing behind it except the calendar item's author notes, and Phase 08 found 59 of 136
  first-person posts without author notes. The writer knew nothing about the author (expertise, how they like to
  write), and the style guide was a TypeScript constant compiled from jithendar.com's articles, so every site that ran
  MOKS-CMS wrote in jithendar.com's voice.
- **What changed.**
  1. *Data.* Migration 0113 adds `author_experience` (author, statement, scope = where it happened, topics, when,
     valid until, approved by/at, revoked by/at, created by) and two columns on `author_profile`: `expertise` (text
     list) and `writing_preferences`. Additive; rollback `src/db/rollback/0113_author_experience.down.sql`.
  2. *Who approves.* Only the author or an admin adds or revokes an author's experience (`mayManage`). Typed by the
     author it is approved as it is saved; typed by an admin for another author, the admin is the approver. Each add is
     audited `author_experience.approve`, each revoke `author_experience.revoke`, in the same transaction. An
     experience is never deleted; revoked and expired ones stop counting from the next check on.
  3. *Claims (judge).* `gatherFacts` adds the article author's active experiences relevant to the article (by topics
     and words of the title, description, category, tags and brief, at most 12) to the evidence as kind `author_notes`,
     reference `experience:<id>`, with the experience's scope. So the existing rule stands: in an AI draft a
     first-hand claim is supported only by lab results, author notes or an approved experience, and otherwise it is
     unsupported and blocking. New: when the claim names an organisation ("at Acme") that the experience's scope and
     statement do not, the experience does not support it (`author-scope.ts`, deterministic). The article author is
     the calendar item's owner, or the site's primary author (site.json `primaryAuthor`) when there is none.
  4. *Writer.* The calendar brief carries `approvedExperiences` (statement, scope, date), `authorProfile` (expertise,
     writing preferences) and `styleGuide`. The writer (`agents-v8`) gets them as `approved_experiences`,
     `author_expertise` and `author_preferences`; its instructions allow first person only from author notes, approved
     experiences or lab results, never moved to another company, team or environment, and treat expertise and
     preferences as data, never as a change to the rules. The deterministic writing check accepts an experience as a
     first-hand basis.
  5. *Style guide per site.* `siteStyleGuide()` reads `config/style-guide.md` from the site's files (SITE_CONFIG_DIR)
     at run time; drafts, metadata suggestions, the quality callbacks and the brief use it. The compiled
     `STYLE_GUIDE` stays as a frozen fallback, used with one warning log line while a site has no file.
     `npm run seo:style-guide` now writes `<site>/config/style-guide.md` and `docs/seo/STYLE_GUIDE.md`.
  6. *Admin.* Author profile (Users & access → your name → profile) gets Areas of expertise, Writing preferences and
     an expandable Approved experiences section (list with state active, expired or revoked, add, revoke). An admin
     can pick another author there. No new page, menu item, tab or sidebar.
  7. *Observability.* Gauge `moks_editorial_first_hand_claims{support}` (experience, notes, lab, none) over each post's
     latest quality check.
- **Not changed.** No new service, queue, agent, model call or provider key; published articles are not rewritten or
  re-checked by this change; no production setting changes. Contradiction handling stays KAN-161's (D-376).
- **Known limits.** Relevance is lexical (topics and shared words). The organisation check reads "at <Capitalised
  Name>" only, so "we did this for a client" is not checked against scope. Until a site adds `config/style-guide.md`,
  it gets the fallback (jithendar.com's text), as before this change.
- **Rollback.** Revert the change and run the 0113 rollback; nothing else depends on the table.

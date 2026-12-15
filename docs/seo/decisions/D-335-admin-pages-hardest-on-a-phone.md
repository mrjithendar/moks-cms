## D-335 Admin pages that were hardest on a phone: posts, Bulk SEO, runs, reports, users, audit (UI plan phase 3, 2026-12-15)

**Asked.** The owner approved the site-wide UI and UX plan and asked for every phase: "Proceed with all phases",
"Expedite progress", "You go with your recommendations". Phase 3 is the admin pages with the worst phone experience
(about 390px wide), on top of phase 1a (D-331, tables as cards) and phase 1b (D-332, things open in place).

**Found.** The posts list was a hand-made table (no card view) with a 288px title column. Bulk SEO's fields sat in a
table about 1000px wide and its Save bar scrolled away. Discovery runs listed thirteen counts per run. Calendar
results explained its numbers on hover, which a phone does not have. Page insights, Data sync and System load drew
nine-column rows as cards nine lines tall, and their sort links sat in headings a phone does not show. Reports opened
with four header buttons, an info box and a filter box. Users opened with two large forms before the list. The audit
log was the longest admin scroll. Practice's difficulty mix was five unlabelled 55px number boxes. Appearance on a
phone had a draft bar fixed at the bottom and the section's sticky header at the top, which covered about 200px; the
admin Menu bar (sticky on a phone) also covered the editor's top bar and other sticky bars.

**Decided.**

- Phone cards everywhere: the posts list uses `data-stack` (checkbox beside the title; section and author left out on a
  phone, `data-phone-hide`; search and its button on one row, the two selects side by side). A new
  `Table stack="grid"` puts a card's figures three to a line under the row's name (`data-phone-wide` for a cell that
  needs the line): Page insights, Data sync, System load, Calendar results, Reports, Users and the audit log.
- Sort becomes a select on a phone: new `PhoneSort` (a GET form keeping the page's other keys) on Page insights and
  Calendar results.
- Tap, not hover: a Calendar results number opens its window (dates, clicks, impressions, position, sessions) in place.
- Discovery runs: a run's card shows Found, New and Valid; the other counts fold under "More counts". Run details
  still open inside their row (D-330).
- Reports: one "New report" button and a More menu (Generate and email, Weekly briefing now, Monthly briefing now);
  email details move under "How this works" unless email is not set up; filters fold (FilterFold, with chips).
- Users: the list first; "Invite demo user" and "Add user with a password" open in place (InlinePanel); Delete keeps
  ConfirmForm.
- Audit log: on a phone the security figures are one sentence of real counts; the busiest addresses and accounts fold
  under "Where the failures came from" at every width.
- Bulk SEO: filters fold; the Save bar sticks at the top while posts scroll; the noindex box has a visible label.
- Post and page editor: the formatting toolbar is sticky on a phone too, placed under the top bar by its measured
  height; Preview opens at phone width on a phone; the readiness checks and AI draft notes (with lab re-verification
  and command output blocks) head the settings column on a wide screen and sit under the title below 1280px.
- Pages list: row actions use `RowActions` (More on a phone).
- Practice roles and topics: difficulty mix is one labelled row per level on a phone; topic rows are small cards of
  labelled fields.
- Appearance: one sticky bar at every width (section name, draft state, Discard, Preview, Publish); the section's own
  sticky header is off there. Preview opens at phone width on a phone.
- `--admin-menu-bar` (globals.css, 45px below 768px) offsets the editor bars, the Appearance bar, Bulk SEO's bar and
  the settings sticky header so they stay under the phone Menu bar.

**Not done.** Nothing in the brief was left out. No setting and no migration.

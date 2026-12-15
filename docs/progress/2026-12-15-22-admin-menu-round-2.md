## Admin menu round 2: views as sub-items, Calendar sections tidied (feature, 2026-12-15)

**Before:** Posts, Pages, Comments, Messages and Bookings each had a row of status tabs on the page; Media generation
history had a Kind select; Editorial's Library showed writing and image profiles on one page; the Calendar's "SEO agent
is writing" panel sat under the counts and filters; Discovery's activity showed every run of a fixed period; Review
queue had a separate Rescan control and an unaligned list; Results mixed button sizes and drew sources and categories
side by side; Promotion had a Show select and cards side by side.

**After (D-322):** every one of those views is a menu sub-item (Posts → Published, Drafts, All, In review, Scheduled,
Archived, Trash, Bulk SEO; Pages → Trash; Comments, Messages and Bookings → their views; Media → History → Images,
Videos; Calendar → Promotion → its five views), drawn one level deeper where needed, and no page has the tabs any more.
Renamed: Review queue → Review, Generation history → History, Editorial settings → Settings, Content sources → Sources,
Topic categories → Categories; Writing & image profiles is two entries, Writing profiles and Image profiles. The
"writing" panel is first on the Calendar page. Discovery activity, the funnel and the runs share one period filter
(Latest 10 by default, Today, This week, Last week, This month, Last month, Custom range). Review lists the unreviewed
drafts in columns with check boxes and "Re-review selected"; Results uses one button size and stacks its lists;
Promotion is one column. The Calendar list has a Source column beside Status, and its Source filter uses short names (All, Ask the Blog and Promotion apart, Calendar, Ideas, DataForSEO, Editorial, GitHub, Manual, News, X.com). A Discovery run's details name the topics it handed on. The planner has a Week | Month switch, today outlined, weekends shaded and a Move button.

**How:** views are query-string menu entries (`src/lib/admin-views.ts`); `arrangeMenu` records each entry's ancestors
so an entry two levels down is drawn indented and its parents stay open (`src/lib/admin-menu.ts`,
`components/admin/AdminNav.tsx`). Old addresses still work (plain addresses keep their old default view; old discovery
keys redirect). Discovery's finish callback records the handed-on titles on the run's sync record (`detail.handedOn`); the Calendar's source SQL keeps `ask` and `promotion` apart only for the list (`splitAi`), so recorded outcomes and the agent's `source:ai` tag are unchanged. No migration. Tests: tests/admin-menu-round-2.test.tsx, tests/discovery-period-scope.test.ts,
tests/review-results-layout.test.tsx, tests/promotion-planner-views.test.ts, tests/source-labels.test.ts, tests/editorial-topic-flows.test.ts.
